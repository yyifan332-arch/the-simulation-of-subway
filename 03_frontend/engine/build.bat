@echo off
rem ============================================================================
rem  前端引擎主机构建入口（双后端、两棵 include 树、两个 exe）
rem
rem  真·权威构建入口是 02_backend_yyf\build.bat host（出 yyf_sim.exe + 运营侧主机）。
rem  本脚本只编前端两个主机，供只改了 03_frontend 侧时快速重建：
rem      yyf_export.exe     运营侧（-I 02_backend_yyf\include）
rem      test01_export.exe  乘客侧（-I 01_backend_test01\include）
rem
rem  用法： build.bat            编出两个 exe
rem         build.bat debug      不加 -O2
rem         build.bat yyf        只编运营侧
rem         build.bat test01     只编乘客侧
rem
rem  ⚠️ 两个后端**绝不**共用 -I：同名 header guard 会让第二个头被静默跳过。
rem ============================================================================
chcp 65001 >nul
setlocal
set "HERE=%~dp0"
set "YYF=%HERE%..\..\02_backend_yyf"
set "TEST01=%HERE%..\..\01_backend_test01"
set "WHICH=%~1"
if /I "%WHICH%"=="debug" set "WHICH="
if /I "%WHICH%"=="" set "WHICH=all"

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
    echo [build] 未找到 g++。
    endlocal
    exit /b 1
)

set "OPT=-O2"
if /I "%~1"=="debug" set "OPT=-O0 -g"

set "BUILD_YYF=0"
set "BUILD_TEST01=0"
if /I "%WHICH%"=="all" set "BUILD_YYF=1"
if /I "%WHICH%"=="all" set "BUILD_TEST01=1"
if /I "%WHICH%"=="yyf" set "BUILD_YYF=1"
if /I "%WHICH%"=="test01" set "BUILD_TEST01=1"
if "%BUILD_YYF%%BUILD_TEST01%"=="00" (
    echo [build] 未知目标：%WHICH%（可用：all / yyf / test01 / debug）
    endlocal
    exit /b 1
)

echo [build] 编译器 : %GPP%
echo [build] 优化    : %OPT%

if "%BUILD_YYF%"=="1" (
    if not exist "%YYF%\include\Simulation.h" (
        echo [build] 未找到运营侧源码树：%YYF%\include
        endlocal
        exit /b 1
    )
    echo [build] 运营侧  : %YYF%\include  -^>  yyf_export.exe
    "%GPP%" %OPT% -std=c++11 -w -I "%YYF%\include" "%HERE%yyf_export.cpp" -o "%HERE%yyf_export.exe"
    if errorlevel 1 (
        echo [build] 运营侧编译失败
        endlocal
        exit /b 1
    )
)

if "%BUILD_TEST01%"=="1" (
    if not exist "%TEST01%\include\Simulation.h" (
        echo [build] 未找到乘客侧源码树：%TEST01%\include
        endlocal
        exit /b 1
    )
    echo [build] 乘客侧  : %TEST01%\include  -^>  test01_export.exe
    "%GPP%" %OPT% -std=c++11 -w -I "%TEST01%\include" "%HERE%test01_export.cpp" -o "%HERE%test01_export.exe"
    if errorlevel 1 (
        echo [build] 乘客侧编译失败
        endlocal
        exit /b 1
    )
)

echo [build] 成功
endlocal
exit /b 0