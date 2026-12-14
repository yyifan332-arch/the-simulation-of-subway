@echo off
rem ============================================================================
rem  02_backend_yyf —— 唯一权威构建入口
rem
rem  产物：
rem    build\yyf_sim.exe                     内核批处理入口（本仓库自己的回归/批跑）
rem    03_frontend\engine\yyf_export.exe     前端引擎主机（逐刻采样导出 19 键数据集）
rem
rem  用法：
rem    build.bat                 -O2 构建 yyf_sim.exe
rem    build.bat host            额外构建前端主机 yyf_export.exe
rem    build.bat debug           -O0 -g 构建 yyf_sim.exe
rem    build.bat <g++完整路径>    指定编译器
rem
rem  与 WuDR 最大的不同：只有 **一条 -I**（include 是一棵自洽的树），
rem  不再有 9 条顺序敏感的 -I，也没有 19 个同名 header guard 混编风险。
rem ============================================================================
chcp 65001 >nul
setlocal
set "HERE=%~dp0"
set "ROOT=%HERE%.."

set "GPP=%~1"
if /I "%GPP%"=="debug" set "GPP="
if /I "%GPP%"=="host" set "GPP="
if not "%GPP%"=="" goto :have_gpp
for %%P in (
    "D:\MinGW64\bin\g++.exe"
    "C:\MinGW64\bin\g++.exe"
    "D:\dev-c++\Dev-Cpp\MinGW64\bin\g++.exe"
    "C:\msys64\mingw64\bin\g++.exe"
    "C:\MinGW\bin\g++.exe"
    "C:\TDM-GCC-64\bin\g++.exe"
) do (
    if not defined GPP if exist %%P set "GPP=%%~P"
)
:have_gpp
if not defined GPP (
    echo [build] 未找到 g++。请安装 MinGW-w64，或用 build.bat ^<g++完整路径^> 指定。
    endlocal
    exit /b 1
)

set "OPT=-O2"
if /I "%~1"=="debug" set "OPT=-O0 -g"

if not exist "%HERE%src\main.cpp" (
    echo [build] 未找到 02_backend_yyf\src\main.cpp
    endlocal
    exit /b 1
)
if not exist "%ROOT%\build" mkdir "%ROOT%\build"

echo [build] 编译器 : %GPP%
echo [build] 优化    : %OPT%
echo [build] 源码    : %HERE%src\main.cpp
echo [build] 产物    : %ROOT%\build\yyf_sim.exe

"%GPP%" %OPT% -std=c++11 -w -I "%HERE%include" "%HERE%src\main.cpp" -o "%ROOT%\build\yyf_sim.exe"
if errorlevel 1 (
    echo [build] 失败
    endlocal
    exit /b 1
)
echo [build] 成功 -^> %ROOT%\build\yyf_sim.exe

if /I not "%~1"=="host" (
    endlocal
    exit /b 0
)
if not exist "%ROOT%\03_frontend\engine" (
    echo [build] 未找到 03_frontend\engine
    endlocal
    exit /b 1
)
echo [build] 构建前端主机 -^> %ROOT%\03_frontend\engine\yyf_export.exe
"%GPP%" %OPT% -std=c++11 -w -I "%HERE%include" "%ROOT%\03_frontend\engine\yyf_export.cpp" -o "%ROOT%\03_frontend\engine\yyf_export.exe"
if errorlevel 1 (
    echo [build] 前端主机构建失败
    endlocal
    exit /b 1
)
echo [build] 成功 -^> yyf_export.exe
endlocal
exit /b 0