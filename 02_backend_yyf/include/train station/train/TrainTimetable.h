#ifndef TRAIN_TIMETABLE_H
#define TRAIN_TIMETABLE_H

#include "../../Common/Common.h"
#include "../shared/Line.h"

#include <algorithm>
#include <cctype>
#include <cerrno>
#include <climits>
#include <cstdlib>
#include <fstream>
#include <map>
#include <sstream>
#include <string>
#include <vector>

// ============================================================================
// 固定列车时刻表
// ----------------------------------------------------------------------------
// CSV 是运营计划的权威来源；Train/StopInfo 只保存执行状态和实际事实。
// 时间统一为相对仿真起点的秒数，输入同时接受 SS、MM:SS、HH:MM:SS。
// ============================================================================

struct TimetableStop
{
    int StopIndex;
    int StationID;
    int PlannedArrivalTime;
    int PlannedDepartureTime;
    int MinDwell;
    bool bStop;

    TimetableStop()
        : StopIndex(-1), StationID(-1), PlannedArrivalTime(-1)
        , PlannedDepartureTime(-1), MinDwell(0), bStop(true)
    {
    }
};

struct TimetableService
{
    int ServiceID;
    std::string TrainNo;
    int Direction;
    std::vector<TimetableStop> Stops;

    TimetableService()
        : ServiceID(-1), Direction(1)
    {
    }
};

inline std::string TTTrim(const std::string& text)
{
    const size_t begin = text.find_first_not_of(" \t\r\n");
    if (begin == std::string::npos) return "";
    const size_t end = text.find_last_not_of(" \t\r\n");
    return text.substr(begin, end - begin + 1);
}

inline std::vector<std::string> TTSplit(const std::string& text, char delimiter)
{
    std::vector<std::string> parts;
    std::string current;
    for (size_t i = 0; i < text.size(); ++i)
    {
        if (text[i] == delimiter)
        {
            parts.push_back(TTTrim(current));
            current.clear();
        }
        else
        {
            current.push_back(text[i]);
        }
    }
    parts.push_back(TTTrim(current));
    return parts;
}

inline bool TTParseNonNegativeInt(const std::string& text, int& value)
{
    const std::string trimmed = TTTrim(text);
    if (trimmed.empty()) return false;
    errno = 0;
    char* end = nullptr;
    const long parsed = std::strtol(trimmed.c_str(), &end, 10);
    if (errno != 0 || end == trimmed.c_str() || *end != '\0'
        || parsed < 0 || parsed > INT_MAX)
        return false;
    value = static_cast<int>(parsed);
    return true;
}

inline bool TTParseClockPart(const std::string& text, int& value)
{
    if (text.empty()) return false;
    int parsed = 0;
    for (size_t i = 0; i < text.size(); ++i)
    {
        if (!std::isdigit(static_cast<unsigned char>(text[i]))) return false;
        parsed = parsed * 10 + (text[i] - '0');
        if (parsed > INT_MAX) return false;
    }
    value = parsed;
    return true;
}

inline bool ParseTimetableTime(const std::string& text, int& seconds)
{
    const std::string trimmed = TTTrim(text);
    if (trimmed.empty()) return false;

    std::vector<std::string> parts = TTSplit(trimmed, ':');
    if (parts.size() == 1)
    {
        int value = 0;
        if (!TTParseNonNegativeInt(parts[0], value)) return false;
        seconds = value;
        return true;
    }
    if (parts.size() == 2 || parts.size() == 3)
    {
        int values[3] = {0, 0, 0};
        const int offset = (parts.size() == 2) ? 1 : 0;
        for (size_t i = 0; i < parts.size(); ++i)
            if (!TTParseClockPart(parts[i], values[offset + static_cast<int>(i)]))
                return false;

        if (values[1] > 59 || values[2] > 59) return false;
        const long long total =
            static_cast<long long>(values[0]) * 3600
            + static_cast<long long>(values[1]) * 60
            + values[2];
        if (total > INT_MAX) return false;
        seconds = static_cast<int>(total);
        return true;
    }
    return false;
}

class TrainTimetable
{
public:
    void Clear()
    {
        Services.clear();
        ServiceIndex.clear();
        NextServiceStartIndex = 0;
    }

    bool Parse(std::istream& input, const Line& line, std::string& errorMsg)
    {
        Clear();
        errorMsg.clear();

        std::string headerLine;
        int lineNumber = 0;
        while (std::getline(input, headerLine))
        {
            ++lineNumber;
            headerLine = TTTrim(headerLine);
            if (!headerLine.empty() && headerLine[0] != '#') break;
        }
        if (headerLine.empty())
        {
            errorMsg = "时刻表为空或缺少表头";
            return false;
        }

        std::vector<std::string> headers = TTSplit(headerLine, ',');
        if (!headers.empty() && headers[0].size() >= 3
            && static_cast<unsigned char>(headers[0][0]) == 0xEF
            && static_cast<unsigned char>(headers[0][1]) == 0xBB
            && static_cast<unsigned char>(headers[0][2]) == 0xBF)
            headers[0] = headers[0].substr(3);

        static const char* required[] = {
            "service_id", "train_no", "direction", "stop_index",
            "station_id", "arrival_time", "departure_time",
            "min_dwell", "stop_flag"
        };
        const int requiredCount =
            static_cast<int>(sizeof(required) / sizeof(required[0]));
        std::map<std::string, int> column;
        for (int i = 0; i < static_cast<int>(headers.size()); ++i)
            column[TTTrim(headers[i])] = i;
        for (int i = 0; i < requiredCount; ++i)
        {
            if (column.find(required[i]) == column.end())
            {
                errorMsg = std::string("时刻表缺少字段：") + required[i];
                return false;
            }
        }

        std::map<int, TimetableService> serviceMap;
        std::map<int, std::map<int, TimetableStop> > stopMap;

        std::string lineText;
        while (std::getline(input, lineText))
        {
            ++lineNumber;
            lineText = TTTrim(lineText);
            if (lineText.empty() || lineText[0] == '#') continue;

            std::vector<std::string> fields = TTSplit(lineText, ',');
            if (static_cast<int>(fields.size()) <= column["stop_flag"])
            {
                std::ostringstream oss;
                oss << "时刻表第" << lineNumber << "行列数不足";
                errorMsg = oss.str();
                return false;
            }

            int serviceID = 0;
            int stopIndex = 0;
            int stationID = 0;
            int arrivalTime = 0;
            int departureTime = 0;
            int minDwell = 0;
            int stopFlag = 0;
            const std::string& trainNo = fields[column["train_no"]];
            const std::string& directionText = fields[column["direction"]];

            if (!TTParseNonNegativeInt(fields[column["service_id"]], serviceID)
                || serviceID <= 0)
            {
                std::ostringstream oss;
                oss << "时刻表第" << lineNumber << "行 service_id 非法";
                errorMsg = oss.str();
                return false;
            }
            if (!TTParseNonNegativeInt(fields[column["stop_index"]], stopIndex))
            {
                std::ostringstream oss;
                oss << "时刻表第" << lineNumber << "行 stop_index 非法，service_id="
                    << serviceID;
                errorMsg = oss.str();
                return false;
            }
            if (!TTParseNonNegativeInt(fields[column["station_id"]], stationID)
                || stationID <= 0)
            {
                std::ostringstream oss;
                oss << "时刻表第" << lineNumber << "行 station_id 非法，service_id="
                    << serviceID;
                errorMsg = oss.str();
                return false;
            }
            if (!ParseTimetableTime(fields[column["arrival_time"]], arrivalTime)
                || !ParseTimetableTime(fields[column["departure_time"]], departureTime)
                || !TTParseNonNegativeInt(fields[column["min_dwell"]], minDwell)
                || !TTParseNonNegativeInt(fields[column["stop_flag"]], stopFlag)
                || stopFlag > 1)
            {
                std::ostringstream oss;
                oss << "时刻表第" << lineNumber << "行时间或停站字段非法，service_id="
                    << serviceID;
                errorMsg = oss.str();
                return false;
            }

            int direction = 0;
            if (directionText == "up") direction = DIRECTION_UP;
            else if (directionText == "down") direction = DIRECTION_DOWN;
            else
            {
                std::ostringstream oss;
                oss << "时刻表第" << lineNumber
                    << "行 direction 必须为 up/down，service_id=" << serviceID;
                errorMsg = oss.str();
                return false;
            }

            TimetableService& service = serviceMap[serviceID];
            if (service.ServiceID < 0)
            {
                service.ServiceID = serviceID;
                service.TrainNo = trainNo;
                service.Direction = direction;
            }
            else if (service.TrainNo != trainNo || service.Direction != direction)
            {
                std::ostringstream oss;
                oss << "时刻表第" << lineNumber
                    << "行同一 service_id 的 train_no/direction 不一致："
                    << serviceID;
                errorMsg = oss.str();
                return false;
            }

            if (arrivalTime > departureTime || minDwell > departureTime - arrivalTime)
            {
                std::ostringstream oss;
                oss << "时刻表第" << lineNumber
                    << "行到发时间或 min_dwell 非法，service_id="
                    << serviceID << "，stop_index=" << stopIndex;
                errorMsg = oss.str();
                return false;
            }
            if (stopFlag == 0 && arrivalTime != departureTime)
            {
                std::ostringstream oss;
                oss << "时刻表第" << lineNumber
                    << "行越站时到发时间必须相同，service_id="
                    << serviceID << "，stop_index=" << stopIndex;
                errorMsg = oss.str();
                return false;
            }

            std::map<int, TimetableStop>& byIndex = stopMap[serviceID];
            if (byIndex.find(stopIndex) != byIndex.end())
            {
                std::ostringstream oss;
                oss << "时刻表第" << lineNumber << "行 stop_index 重复，service_id="
                    << serviceID << "，stop_index=" << stopIndex;
                errorMsg = oss.str();
                return false;
            }

            TimetableStop stop;
            stop.StopIndex = stopIndex;
            stop.StationID = stationID;
            stop.PlannedArrivalTime = arrivalTime;
            stop.PlannedDepartureTime = departureTime;
            stop.MinDwell = minDwell;
            stop.bStop = (stopFlag == 1);
            byIndex[stopIndex] = stop;
        }

        if (serviceMap.empty())
        {
            errorMsg = "时刻表没有有效数据行";
            return false;
        }

        for (std::map<int, TimetableService>::iterator serviceIt = serviceMap.begin();
             serviceIt != serviceMap.end(); ++serviceIt)
        {
            const int serviceID = serviceIt->first;
            TimetableService& service = serviceIt->second;
            std::map<int, TimetableStop>& byIndex = stopMap[serviceID];
            if (byIndex.empty())
            {
                errorMsg = "时刻表乘务没有站次：service_id=" + std::to_string(serviceID);
                return false;
            }
            if (static_cast<int>(byIndex.size()) != line.GetStationCount())
            {
                std::ostringstream oss;
                oss << "时刻表站次数与线路不一致：service_id=" << serviceID
                    << "，rows=" << byIndex.size()
                    << "，expected=" << line.GetStationCount();
                errorMsg = oss.str();
                return false;
            }

            int expectedIndex = 0;
            for (std::map<int, TimetableStop>::const_iterator stopIt = byIndex.begin();
                 stopIt != byIndex.end(); ++stopIt, ++expectedIndex)
            {
                if (stopIt->first != expectedIndex)
                {
                    std::ostringstream oss;
                    oss << "时刻表 stop_index 不连续：service_id=" << serviceID
                        << "，expected=" << expectedIndex
                        << "，actual=" << stopIt->first;
                    errorMsg = oss.str();
                    return false;
                }

                const int expectedStation =
                    GetExpectedStationID(line, service.Direction, expectedIndex);
                if (stopIt->second.StationID != expectedStation)
                {
                    std::ostringstream oss;
                    oss << "时刻表站序与线路不一致：service_id=" << serviceID
                        << "，stop_index=" << expectedIndex
                        << "，expected_station=" << expectedStation
                        << "，actual_station=" << stopIt->second.StationID;
                    errorMsg = oss.str();
                    return false;
                }
                service.Stops.push_back(stopIt->second);
            }

            for (size_t i = 0; i + 1 < service.Stops.size(); ++i)
            {
                if (service.Stops[i].PlannedDepartureTime
                    > service.Stops[i + 1].PlannedArrivalTime)
                {
                    std::ostringstream oss;
                    oss << "时刻表跨站时序倒退：service_id=" << serviceID
                        << "，stop_index=" << i;
                    errorMsg = oss.str();
                    return false;
                }
            }
        }

        for (std::map<int, TimetableService>::const_iterator it = serviceMap.begin();
             it != serviceMap.end(); ++it)
            Services.push_back(it->second);

        std::sort(Services.begin(), Services.end(),
            [](const TimetableService& a, const TimetableService& b)
            {
                const int aTime = a.Stops.empty() ? INT_MAX
                    : a.Stops[0].PlannedArrivalTime;
                const int bTime = b.Stops.empty() ? INT_MAX
                    : b.Stops[0].PlannedArrivalTime;
                if (aTime != bTime) return aTime < bTime;
                return a.ServiceID < b.ServiceID;
            });
        for (size_t i = 0; i < Services.size(); ++i)
            ServiceIndex[Services[i].ServiceID] = i;
        NextServiceStartIndex = 0;
        return true;
    }

    bool LoadFromFile(const std::string& filePath, const Line& line,
                      std::string& errorMsg)
    {
        Clear();
        const std::string resolved = ResolveFilePath(filePath);
        std::ifstream input(resolved.c_str());
        if (!input.is_open())
        {
            errorMsg = "无法打开时刻表文件：" + resolved;
            return false;
        }
        return Parse(input, line, errorMsg);
    }

    const TimetableService* FindService(int serviceID) const
    {
        std::map<int, size_t>::const_iterator it = ServiceIndex.find(serviceID);
        if (it == ServiceIndex.end()) return nullptr;
        return &Services[it->second];
    }

    const std::vector<TimetableService>& GetServices() const
    {
        return Services;
    }

    void ConsumeDueServices(int currentTime,
                            std::vector<const TimetableService*>& dueServices)
    {
        dueServices.clear();
        while (NextServiceStartIndex < Services.size())
        {
            const TimetableService& service =
                Services[NextServiceStartIndex];
            if (service.Stops.empty()
                || service.Stops[0].PlannedArrivalTime > currentTime)
                break;
            dueServices.push_back(&service);
            ++NextServiceStartIndex;
        }
    }

private:
    static int GetExpectedStationID(const Line& line, int direction, int index)
    {
        if (direction == DIRECTION_UP) return line.GetStationIDByIndex(index);
        return line.GetStationIDByIndex(line.GetStationCount() - 1 - index);
    }

    std::vector<TimetableService> Services;
    std::map<int, size_t> ServiceIndex;
    size_t NextServiceStartIndex = 0;
};

#endif // TRAIN_TIMETABLE_H
