@echo off
setlocal EnableExtensions

rem ---------------------------------------------------------------------------
rem Curo CRM - refresh the mail mirror on a timer.
rem
rem Task Scheduler runs this every N minutes. It POSTs /api/mail/sync on the local
rem Next.js server with the bearer token from mail-sync.headers and appends the
rem answer to logs\mail-sync.log.
rem
rem The token lives in that headers file, not in this script, so this file can be
rem kept in git and nothing secret ends up in the task's command line (which is
rem visible in Task Manager and in the event log).
rem
rem Edit PORT if the app does not listen on 3000 - it must match the port `next start`
rem binds (and, behind IIS, the port web.config rewrites to). Everything else is
rem derived from this script's own location, so it works wherever the app is deployed.
rem ---------------------------------------------------------------------------

set "PORT=3000"

rem The app root is this script's parent folder, resolved to a clean absolute path.
for %%I in ("%~dp0..") do set "APP=%%~fI"

set "LOG=%APP%\logs\mail-sync.log"
set "HEADERS=%APP%\mail-sync.headers"
set "OUT=%TEMP%\curo-mail-sync-%RANDOM%%RANDOM%.json"

if not exist "%APP%\logs" mkdir "%APP%\logs"

if not exist "%HEADERS%" (
  >>"%LOG%" echo [%DATE% %TIME%] %HEADERS% is missing. It must hold one line - ^
Authorization: Bearer ^<MAIL_SYNC_TOKEN^> - saved as UTF-8 without a BOM.
  exit /b 2
)

rem -sS          quiet, but errors still reach the log
rem -f           a 401/503 becomes exit code 22, so Task Scheduler's "Last Run
rem              Result" is red when the token is wrong or missing
rem --max-time    the first run after a deploy may read a backlog
rem %RANDOM%     two overlapping runs cannot overwrite each other's answer
rem \n in -w     curl expands it, so the status code does not run into the next line
"%SystemRoot%\System32\curl.exe" -sS -f --max-time 900 ^
  -H "@%HEADERS%" ^
  -X POST ^
  -o "%OUT%" ^
  -w "HTTP %%{http_code}\n" ^
  "http://127.0.0.1:%PORT%/api/mail/sync" >>"%LOG%" 2>&1

set "CODE=%ERRORLEVEL%"

>>"%LOG%" echo ---- [%DATE% %TIME%] exit %CODE% ----
if exist "%OUT%" (
  type "%OUT%" >>"%LOG%"
  >>"%LOG%" echo.
  del "%OUT%" 2>nul
)

exit /b %CODE%
