@echo off
setlocal EnableExtensions

rem ---------------------------------------------------------------------------
rem Curo CRM - keep the mail mirror warm, on a timer.
rem
rem Task Scheduler runs this every few minutes. It sweeps every mailbox the
rem listener watches once (INBOX and the folders beside it), and every sweep that
rem inserted something also queues and sends the desktop notifications for it -
rem the same code path the resident listener uses, so there is only one set of
rem rules about who hears about what.
rem
rem Why a sweep and not the resident `mail:listen`: a short-lived process cannot
rem wedge, holds no IDLE connection open to Exchange overnight, and needs no
rem service manager. The cost is latency - mail is announced within one interval
rem instead of within seconds - which is the right trade for a CRM sidebar.
rem
rem Everything is derived from this script's own location, so it works wherever
rem the app is deployed. The log is appended, never truncated: read it with
rem `Get-Content <app>\logs\mail-listen.log -Tail 40`.
rem ---------------------------------------------------------------------------

rem The app root is this script's parent folder, resolved to a clean absolute path.
for %%I in ("%~dp0..") do set "APP=%%~fI"

set "LOG=%APP%\logs\mail-listen.log"
set "NODE=%ProgramFiles%\nodejs\node.exe"

if not exist "%APP%\logs" mkdir "%APP%\logs"

rem A log that is never rotated eventually fills the disk, so keep it to roughly
rem the last megabyte - the tail is the part anyone reads.
if exist "%LOG%" (
  for %%A in ("%LOG%") do if %%~zA GTR 1048576 (
    move /y "%LOG%" "%LOG%.1" >nul 2>&1
  )
)

if not exist "%NODE%" (
  >>"%LOG%" echo ---- [%DATE% %TIME%] %NODE% is missing; install Node.js or point NODE at it.
  exit /b 2
)

cd /d "%APP%"

>>"%LOG%" echo ==== [%DATE% %TIME%] sweep ====
"%NODE%" --disable-warning=MODULE_TYPELESS_PACKAGE_JSON scripts\mail-listen.mjs --once >>"%LOG%" 2>&1

set "CODE=%ERRORLEVEL%"

rem A sweep that inserted nothing announces nothing - that is the listener's rule, and it is
rem right for the happy path, because the outbox is empty whenever mail is flowing. It is wrong
rem after a push service has been unreachable: the rows that failed sit there until some future
rem message is inserted. This drains them, which costs one query on a quiet run and nothing at
rem all when there is nothing to retry.
"%NODE%" --disable-warning=MODULE_TYPELESS_PACKAGE_JSON scripts\mail-notify.mjs --flush-only >>"%LOG%" 2>&1

rem The sweep's code is the one Task Scheduler shows: a failed flush is already in the log above,
rem and must not overwrite the answer to "did the mirror keep up".
>>"%LOG%" echo ---- [%DATE% %TIME%] exit %CODE% ----

exit /b %CODE%
