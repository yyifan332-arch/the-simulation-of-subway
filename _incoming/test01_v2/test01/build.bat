@echo off
rem ============================================================
rem  一键构建（默认开启 -O2 优化）
rem    用法:  build.bat          构建（-O2）
rem           build.bat debug    构建（不加优化，便于逐行调试）
rem  产物:  main.exe（在项目根目录），运行后把"总报告"写入 output\simulation_report.txt
rem ============================================================
setlocal
set "ROOT=%~dp0"
set "GPP=g++"
if exist "D:\dev-c++\Dev-Cpp\MinGW64\bin\g++.exe" set "GPP=D:\dev-c++\Dev-Cpp\MinGW64\bin\g++.exe"

set "OPT=-O2"
if /I "%~1"=="debug" set "OPT="

echo [build] 编译器: %GPP%
echo [build] 启动入口: src\main.cpp（唯一入口）
echo [build] 优化选项: %OPT%（空 = 不加优化）
"%GPP%" %OPT% -std=c++11 -Wall -Wextra -Wno-unused-parameter -I "%ROOT%include" "%ROOT%src\main.cpp" -o "%ROOT%main.exe"
if errorlevel 1 (
    echo [build] 失败
    endlocal
    exit /b 1
)
echo [build] 成功 -^> main.exe
endlocal
