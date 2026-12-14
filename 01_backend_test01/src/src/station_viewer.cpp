// ==================== 站台绘制报告查看器 ====================
// 独立程序（不依赖仿真头文件）：读取仿真报告（output/simulation_report.txt，
// 需含 [站台绘制] 调试日志），交互式显示：
//   1) 单个时间刻的站台平面图（符号图例见下）
//   2) 当前仿真时刻（T = x / 最大时刻）
//   3) 该时刻本站列车是否有到发（来自 [列车运行] 日志：列车ID 到站/离站/终点站销毁）
//   4) 图例
// 并可前后切换时刻（上一刻 / 下一刻）。
//
// 用法:
//   station_viewer.exe <仿真报告文件> [站台ID]
//   station_viewer.exe <仿真报告文件> [站台ID] --dump <时刻T>   （非交互：打印指定时刻后退出，便于脚本）
//
// 交互控制:
//   ←/→ 或 P/N = 上一刻 / 下一刻      S = 切换站台（报告含多站台时）
//   数字 + 回车 = 跳转到指定时刻       Q = 退出
//   支持管道输入（脚本化）：发送 'n'/'p'/'s'/'q'、数字+回车，或 ESC [ A/B/C/D 方向键。
//
// 编译: g++ -std=c++11 -O2 src/station_viewer.cpp -o src/station_viewer.exe
#include <iostream>
#include <fstream>
#include <string>
#include <vector>
#include <map>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#ifdef _WIN32
#include <windows.h>
#include <conio.h>
#endif

// ---- 数据结构 ----
struct Frame {
    std::vector<std::string> rows;   // 行号 -> 内容（宽度固定，缺失行为空串）
    int pool = 0;                    // 该帧 Boids 池人数
    std::string algo;                // Boids / CA
};

static std::map<int, std::map<int, Frame> > g_frames;        // 站台 -> (T -> 帧)
static std::map<int, std::map<int, std::vector<std::string> > > g_events; // 站台 -> (T -> 列车事件描述)
static int g_maxT = 0;               // 报告中出现过的最大仿真时刻（帧）
static int g_width = 50;             // 站台网格列数（绘制宽度）
static const int kViewRowBegin = 35; // 画面显示起始行（仅显示 35~75 行，覆盖进站/上下车/相对障碍/出站全部关键区域）
static const int kViewRowEnd   = 75; // 画面显示结束行

// 简易整数解析：从 pos 起解析连续数字并前进 pos；无数字返回 -1
static int ParseInt(const std::string& s, size_t& pos)
{
    int v = 0;
    bool any = false;
    while (pos < s.size() && s[pos] >= '0' && s[pos] <= '9')
    {
        v = v * 10 + (s[pos] - '0');
        pos++;
        any = true;
    }
    return any ? v : -1;
}

// 提取行内 "[T=(\d+)]" 标签
static int ParseTickTag(const std::string& line)
{
    size_t p = line.find("[T=");
    if (p == std::string::npos) return -1;
    p += 3;
    return ParseInt(line, p);
}

// ---- 报告解析 ----
static bool ParseReport(const std::string& path, std::string& err)
{
    std::ifstream file(path.c_str());
    if (!file.is_open())
    {
        err = "无法打开文件: " + path;
        return false;
    }

    std::string line;
    int curStation = -1, curT = -1;
    long long lineCount = 0;
    while (std::getline(file, line))
    {
        lineCount++;

        // 1) [站台绘制] 帧头 / 行
        size_t posDraw = line.find("[站台绘制]");
        if (posDraw != std::string::npos)
        {
            size_t posHeader = line.find("==== 站台", posDraw);
            if (posHeader != std::string::npos)
            {
                // 帧头: ==== 站台X 仿真T=NNN（Boids） 池=N ====
                size_t p = posHeader + strlen("==== 站台");
                int st = ParseInt(line, p);
                if (st < 0) continue;
                int T = -1;
                size_t posT = line.find("仿真T=", p);
                if (posT != std::string::npos)
                {
                    p = posT + strlen("仿真T=");
                    T = ParseInt(line, p);
                }
                if (T < 0) continue;
                std::string algo = "?";
                size_t posAlgo = line.find("（", p);
                if (posAlgo != std::string::npos)
                {
                    size_t p2 = posAlgo + strlen("（");   // （ 为多字节字符，须跳过整字符
                    size_t p3 = line.find("）", p2);
                    if (p3 != std::string::npos)
                        algo = line.substr(p2, p3 - p2);
                }
                int pool = 0;
                size_t posPool = line.find("池=", p);
                if (posPool != std::string::npos)
                {
                    p = posPool + strlen("池=");
                    pool = ParseInt(line, p);
                }
                curStation = st;
                curT = T;
                Frame f;
                f.pool = pool;
                f.algo = algo;
                g_frames[st][T] = f;
                if (T > g_maxT) g_maxT = T;
                continue;
            }
            // 行: <行号> <内容>（帧头后的 100 行网格行）
            if (curStation >= 0 && curT >= 0)
            {
                size_t p = posDraw + strlen("[站台绘制]");
                while (p < line.size() && (line[p] == ' ' || line[p] == '\t')) p++;
                int row = ParseInt(line, p);
                if (row >= 0)
                {
                    // 只跳过行号与内容之间的**单个**分隔空格——
                    // 行内容本身以空格开头（空网格格即空格），全部跳过会导致内容整体左移
                    // （如行47的'B'本应在列42~49，被左移到列0~7）。
                    if (p < line.size() && line[p] == ' ') p++;
                    std::string content = (p < line.size()) ? line.substr(p) : "";
                    if ((int)content.size() > g_width) content.resize(g_width);
                    else while ((int)content.size() < g_width) content += ' ';
                    std::map<int, Frame>::iterator it = g_frames[curStation].find(curT);
                    if (it != g_frames[curStation].end())
                    {
                        if ((int)it->second.rows.size() <= row)
                            it->second.rows.resize(row + 1, "");
                        it->second.rows[row] = content;
                    }
                }
            }
            continue;
        }

        // 2) [列车运行] 列车到发（列车ID=N 到站S (方向=D) / 离站S / 终点站S 离站销毁）
        size_t posTrain = line.find("[列车运行]");
        if (posTrain != std::string::npos)
        {
            int T = ParseTickTag(line);
            if (T < 0) continue;
            int trainID = -1;
            size_t p1 = line.find("列车ID=");
            if (p1 != std::string::npos)
            {
                p1 += strlen("列车ID=");
                trainID = ParseInt(line, p1);
            }
            size_t pArr  = line.find(" 到站", p1);
            size_t pTerm = line.find(" 终点站", p1);
            size_t pDep  = line.find(" 离站", p1);
            int station = -1;
            std::string desc;
            if (pArr != std::string::npos)
            {
                size_t p = pArr + strlen(" 到站");
                station = ParseInt(line, p);
                int dir = 0;
                size_t pDir = line.find("方向=", p);
                if (pDir != std::string::npos)
                {
                    p = pDir + strlen("方向=");
                    dir = ParseInt(line, p);
                }
                desc = "列车" + std::to_string(trainID) + " 到站（方向=" +
                       (dir > 0 ? "上行" : "下行") + "）";
            }
            else if (pTerm != std::string::npos)   // 终点站行也含"离站"，须先于 pDep 判断
            {
                size_t p = pTerm + strlen(" 终点站");
                station = ParseInt(line, p);
                desc = "列车" + std::to_string(trainID) + " 终点站离站销毁";
            }
            else if (pDep != std::string::npos)
            {
                size_t p = pDep + strlen(" 离站");
                station = ParseInt(line, p);
                desc = "列车" + std::to_string(trainID) + " 离站";
            }
            if (station >= 0)
                g_events[station][T].push_back(desc);
            continue;
        }
    }
    file.close();
    return true;
}

// ---- 显示一帧 ----
static void DisplayFrame(int station, int T)
{
    std::cout << "==========================================\n";
    std::cout << " 站台 " << station << "   仿真时刻 T = " << T << " / " << g_maxT << "\n";
    std::cout << "------------------------------------------\n";

    // 列车到发
    bool hasEv = false;
    std::map<int, std::map<int, std::vector<std::string> > >::iterator evSt = g_events.find(station);
    if (evSt != g_events.end())
    {
        std::map<int, std::vector<std::string> >::iterator evT = evSt->second.find(T);
        if (evT != evSt->second.end() && !evT->second.empty())
        {
            hasEv = true;
            for (size_t k = 0; k < evT->second.size(); ++k)
                std::cout << "  " << evT->second[k] << "\n";
        }
    }
    if (!hasEv) std::cout << "  （本时刻无列车到发）\n";
    std::cout << "------------------------------------------\n";

    // 站台画面
    std::map<int, std::map<int, Frame> >::iterator stIt = g_frames.find(station);
    if (stIt != g_frames.end())
    {
        std::map<int, Frame>::iterator fIt = stIt->second.find(T);
        if (fIt != stIt->second.end())
        {
            Frame& f = fIt->second;
            std::cout << " 算法=" << f.algo << "  池人数=" << f.pool << "\n";
            // 仅显示 35~75 行（覆盖进站区/上下行候车区/相对障碍/出站区关键区域）；
            // 原代码：全 100 行（0~99）显示，保留注释备查：
            // for (int y = 0; y < 100; ++y)
            for (int y = kViewRowBegin; y <= kViewRowEnd; ++y)
            {
                char rowbuf[16];
                std::snprintf(rowbuf, sizeof(rowbuf), "%3d ", y);
                std::cout << rowbuf;
                if (y < (int)f.rows.size() && !f.rows[y].empty())
                    std::cout << f.rows[y] << "\n";
                else
                    std::cout << std::string(g_width, ' ') << "\n";
            }
        }
        else
        {
            std::cout << " （该时刻无站台画面）\n";
        }
    }
    else
    {
        std::cout << " （报告中无该站台画面）\n";
    }

    // 图例
    std::cout << "------------------------------------------\n";
    std::cout << " 图例: ' '空 'E'进站区 'W'上行候车区 'w'下行候车区 'X'出站区\n";
    std::cout << "       '#'绝对障碍 'R'相对障碍（下客让位区）\n";
    std::cout << "       '>'前往候车中 '<'前往离站中 'q'上车等待 'l'离站等待\n";
    std::cout << "       'B'上车中 'L'离站中 'A'下车中 'T'列车中 'P'其他\n";
    std::cout << "       数字'2'~'9'/'+'=同格 2~9/10+ 人（覆盖状态符号）\n";
    std::cout << "------------------------------------------\n";
}

// ---- 按键读取（控制台 _getch；管道/重定向走 stdin，支持 ESC 方向键）----
static int ReadKey()
{
#ifdef _WIN32
    HANDLE hIn = GetStdHandle(STD_INPUT_HANDLE);
    DWORD mode = 0;
    bool isConsole = (GetConsoleMode(hIn, &mode) != 0);
    if (isConsole)
    {
        int ch = _getch();
        if (ch == 0 || ch == 224)
        {
            int sc = _getch();
            return 256 + sc;      // 扩展键：256 + 扫描码（75← 77→ 72↑ 80↓）
        }
        return ch;
    }
#endif
    int ch = std::cin.get();
    if (ch == EOF) return -1;
    if (ch == '\n') return '\r';
    if (ch == 27)
    {
        int c2 = std::cin.get();   // '['
        int c3 = std::cin.get();   // 'A'/'B'/'C'/'D'
        (void)c2;
        if (c3 == 'A') return 256 + 72;
        if (c3 == 'B') return 256 + 80;
        if (c3 == 'C') return 256 + 77;
        if (c3 == 'D') return 256 + 75;
        return 27;
    }
    return ch;
}

int main(int argc, char** argv)
{
#ifdef _WIN32
    SetConsoleOutputCP(CP_UTF8);
#endif
    if (argc < 2)
    {
        std::cout << "用法: station_viewer <仿真报告文件> [站台ID] [--dump 时刻T]\n";
        return 1;
    }

    std::string err;
    if (!ParseReport(argv[1], err))
    {
        std::cout << err << "\n";
        return 1;
    }
    std::cout << "解析完成：站台 " << g_frames.size() << " 个，最大时刻 T=" << g_maxT << "\n";
    if (g_frames.empty())
    {
        std::cout << "报告中未找到 [站台绘制] 内容（需在仿真中开启'站台绘制'类别并指定站台）。\n";
        return 1;
    }

    // 站台列表
    std::vector<int> stations;
    for (std::map<int, std::map<int, Frame> >::iterator it = g_frames.begin(); it != g_frames.end(); ++it)
        stations.push_back(it->first);

    // 选择站台：命令行指定（argv[2] 为数字时）或默认第一个
    int stIdx = 0;
    if (argc >= 3)
    {
        int want = std::atoi(argv[2]);
        if (want > 0)
        {
            for (size_t k = 0; k < stations.size(); ++k)
                if (stations[k] == want) { stIdx = (int)k; break; }
        }
    }

    // --dump T：非交互打印指定时刻
    for (int a = 3; a < argc - 1; ++a)
    {
        if (std::strcmp(argv[a], "--dump") == 0)
        {
            int T = std::atoi(argv[a + 1]);
            DisplayFrame(stations[stIdx], T);
            return 0;
        }
    }

    // ---- 交互循环 ----
    int curTime = 0;
    std::string numBuf;
    bool isConsole = true;
#ifdef _WIN32
    {
        HANDLE hIn = GetStdHandle(STD_INPUT_HANDLE);
        DWORD mode = 0;
        isConsole = (GetConsoleMode(hIn, &mode) != 0);
    }
#endif
    for (;;)
    {
        if (isConsole) system("cls");
        DisplayFrame(stations[stIdx], curTime);
        std::cout << " 操作: ←/→或P/N=上一刻/下一刻  S=切换站台(" << stations[stIdx]
                  << ")  数字+回车=跳转时刻   Q=退出\n";
        if (!numBuf.empty())
            std::cout << " 输入跳转时刻: " << numBuf << "\n";
        std::cout << "> " << std::flush;

        int ch = ReadKey();
        if (ch == -1) break;                       // 输入结束
        if (ch >= 256)                             // 方向键
        {
            int sc = ch - 256;
            if (sc == 75 || sc == 72) { if (curTime > 0) curTime--; }        // ← ↑
            else if (sc == 77 || sc == 80) { if (curTime < g_maxT) curTime++; } // → ↓
            continue;
        }
        if (ch >= '0' && ch <= '9')
        {
            if (numBuf.size() < 6) numBuf += (char)ch;
            continue;
        }
        if (ch == '\r')
        {
            if (!numBuf.empty())
            {
                int t = std::atoi(numBuf.c_str());
                if (t >= 0 && t <= g_maxT) curTime = t;
                numBuf.clear();
            }
            continue;
        }
        if (ch == 'q' || ch == 'Q') break;
        if (ch == 'n' || ch == 'N') { if (curTime < g_maxT) curTime++; }
        else if (ch == 'p' || ch == 'P') { if (curTime > 0) curTime--; }
        else if (ch == 's' || ch == 'S') { stIdx = (stIdx + 1) % (int)stations.size(); }
    }
    return 0;
}
