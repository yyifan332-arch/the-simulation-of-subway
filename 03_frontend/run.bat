@echo off
rem ============================================================================
rem  Start the frontend  (single backend: test01 v2 / nt)
rem    1) build engine host nt_export.exe  (only when a source is newer)
rem    2) no dataset, or dataset not produced by nt -> archive it and rerun
rem    3) start Flask and open the browser
rem
rem  Usage: run.bat
rem         set TF_PORT=5020 && run.bat
rem         set TF_SIM_SECONDS=600 && run.bat     :: quick small dataset
rem         set TF_REBUILD=1 && run.bat           :: force rebuild
rem
rem  Which CSVs and how many seconds are configured in data\nt_profile.json.
rem
rem  NOTE: this file is intentionally ASCII-only. cmd.exe parses .bat bytes with
rem  the OEM code page, so UTF-8 Chinese comments here break the parser and the
rem  script dies with a pile of "is not recognized as an internal command".
rem  Keep comments in English; Chinese lives in README_nt.md instead.
rem  Also: no "set VAR" inside if(...) blocks that use %VAR% later - batch expands
rem  block variables at parse time. Top-level sets + goto labels only.
rem ============================================================================
chcp 65001 >nul
setlocal
set "HERE=%~dp0"
if "%TF_PORT%"=="" set "TF_PORT=5010"
if "%TF_PY%"=="" set "TF_PY=python"
if "%TF_REBUILD%"=="" set "TF_REBUILD=0"
set "DSFILE=%HERE%data\dataset.json"

echo [run] Python : %TF_PY%
echo [run] Port   : %TF_PORT%
echo [run] Backend: test01 v2 (nt, single backend)
if not "%TF_SIM_SECONDS%"=="" echo [run] SimSec : %TF_SIM_SECONDS% (override)
echo [run] Profile: %HERE%data\nt_profile.json

rem ---------------- dataset source check ----------------
set "DSENGINE="
if not exist "%DSFILE%" goto :need_run

"%TF_PY%" "%HERE%tools\dataset_engine.py" "%DSFILE%" > "%TEMP%\tf_dsengine.txt" 2>nul
set /p DSENGINE=<"%TEMP%\tf_dsengine.txt"
if /I "%DSENGINE%"=="nt" goto :run_ok

echo [run] dataset engine = "%DSENGINE%" (not nt), archiving and rerunning...
set "ORPHAN=%HERE%data\_archive_orphan_%RANDOM%"
mkdir "%ORPHAN%" 2>nul
if not exist "%ORPHAN%\" goto :fail_archive
move /y "%DSFILE%" "%ORPHAN%\" >nul 2>nul
if exist "%HERE%data\passengers.json" move /y "%HERE%data\passengers.json" "%ORPHAN%\" >nul 2>nul
if exist "%HERE%data\series.json"     move /y "%HERE%data\series.json"     "%ORPHAN%\" >nul 2>nul
if exist "%HERE%data\trace_5.json"    move /y "%HERE%data\trace_5.json"    "%ORPHAN%\" >nul 2>nul
if exist "%HERE%data\trace_12.json"   move /y "%HERE%data\trace_12.json"   "%ORPHAN%\" >nul 2>nul
if exist "%HERE%data\trace_17.json"   move /y "%HERE%data\trace_17.json"   "%ORPHAN%\" >nul 2>nul
echo [run] old dataset archived -^> %ORPHAN%

:need_run
echo [run] building host and running...
if "%TF_REBUILD%"=="1"      goto :run_rebuild
if not "%TF_SIM_SECONDS%"=="" goto :run_sim
"%TF_PY%" "%HERE%tools\compose_run.py"
goto :run_check

:run_rebuild
if not "%TF_SIM_SECONDS%"=="" goto :run_rebuild_sim
"%TF_PY%" "%HERE%tools\compose_run.py" --rebuild
goto :run_check

:run_sim
"%TF_PY%" "%HERE%tools\compose_run.py" --sim-seconds %TF_SIM_SECONDS%
goto :run_check

:run_rebuild_sim
"%TF_PY%" "%HERE%tools\compose_run.py" --rebuild --sim-seconds %TF_SIM_SECONDS%

:run_check
if errorlevel 1 goto :fail

:run_ok
echo [run] ready: http://127.0.0.1:%TF_PORT%/
start "" "http://127.0.0.1:%TF_PORT%/"
pushd "%HERE%server"
"%TF_PY%" app.py
popd
endlocal
exit /b 0

:fail_archive
echo [run] cannot create archive dir; aborted (avoid moving files)

:fail
echo [run] start failed
endlocal
exit /b 1
