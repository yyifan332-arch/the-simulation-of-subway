@echo off
rem ============================================================================
rem  构建「旧后端基线主机」—— 仅供 A/B 对拍使用（不参与前端运行）
rem
rem  背景：路线 B 把前端切到 WuDR 之后，01_backend_test01 与 tf_export.cpp 一并冻结；
rem        但"新旧两套口径差异"必须可复核，所以保留一条能随时编出旧主机的能力。
rem        本脚本把 tf_export.cpp 编成 build\baseline\tf_export.exe，
rem        并以**显式** --schedule / --out 运行，不依赖工作目录。
rem
rem  用法：
rem    build_baseline.bat                 编出 build\baseline\tf_export.exe
rem    build_baseline.bat run <输出目录>   编完直接跑一次 11000 s 基线
rem
rem  源码查找顺序：03_frontend\engine\_archive\tf_export.cpp → 03_frontend\engine\tf_export.cpp
rem ============================================================================
chcp 65001 >nul
setlocal
set "HERE=%~dp0"
set "ENGINE=%HERE%..\engine"
set "ROOT=%HERE%..\.."
set "OUTDIR=%ROOT%\build\baseline"

set "SRC="
if exist "%ENGINE%\_archive\tf_export.cpp" set "SRC=%ENGINE%\_archive\tf_export.cpp"
if not defined SRC if exist "%ENGINE%\tf_export.cpp" set "SRC=%ENGINE%\tf_export.cpp"
if not defined SRC (
    echo [baseline] 找不到 tf_export.cpp（既不在 engine\_archive\ 也不在 engine\）
    endlocal
    exit /b 1
)
if not exist "D:\2026.10.6\_archive\2026-10-28_整理\backends\01_backend_test01_LineStation_历史派生\include\Simulation.h" (
    echo [baseline] 找不到冻结基线 01_backend_test01\include\Simulation.h
    endlocal
    exit /b 1
)

set "GPP="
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
if not defined GPP (
    echo [baseline] 未找到 g++。
    endlocal
    exit /b 1
)

if not exist "%OUTDIR%" mkdir "%OUTDIR%"

echo [baseline] 源   : %SRC%
echo [baseline] 引擎 : D:\2026.10.6\_archive\2026-10-28_整理\backends\01_backend_test01_LineStation_历史派生\include
"%GPP%" -O2 -std=c++11 -w -I "D:\2026.10.6\_archive\2026-10-28_整理\backends\01_backend_test01_LineStation_历史派生\include" "%SRC%" -o "%OUTDIR%\tf_export.exe"
if errorlevel 1 (
    echo [baseline] 构建失败
    endlocal
    exit /b 1
)
echo [baseline] 成功 -^> %OUTDIR%\tf_export.exe

if /I not "%~1"=="run" (
    endlocal
    exit /b 0
)

set "RUNOUT=%~2"
if not defined RUNOUT set "RUNOUT=%OUTDIR%\dataset_baseline"
if not exist "%RUNOUT%" mkdir "%RUNOUT%"

echo [baseline] 运行 11000 s 基线 -^> %RUNOUT%
"%OUTDIR%\tf_export.exe" --sim-seconds 11000 --steps 1000000 --schedule "D:\2026.10.6\_archive\2026-10-28_整理\backends\01_backend_test01_LineStation_历史派生\passenger_schedule.csv" --out "%RUNOUT%"
if errorlevel 1 (
    echo [baseline] 运行失败
    endlocal
    exit /b 1
)
echo [baseline] 完成。数据集：%RUNOUT%\dataset.json
endlocal
exit /b 0
