@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0..\.."
echo 正在把常用图纸格式关联到 HiCAD（当前用户，无需管理员）...
set VBS=%~dp0HiCAD.vbs
set ICON=%CD%\resources\HiCAD.ico
for %%E in (dwg dxf dsn dsa art gbr ger stp step igs iges cdr) do (
  reg add "HKCU\Software\Classes\.%%E" /ve /d "HiCAD.%%E" /f >nul
  reg add "HKCU\Software\Classes\HiCAD.%%E" /ve /d "HiCAD 图纸" /f >nul
  reg add "HKCU\Software\Classes\HiCAD.%%E\DefaultIcon" /ve /d "\"%ICON%\",0" /f >nul
  reg add "HKCU\Software\Classes\HiCAD.%%E\shell\open\command" /ve /d "wscript.exe \"%VBS%\" \"%%1\"" /f >nul
)
echo 完成。现在双击 .dwg / .dsn / .art 等文件就会用 HiCAD 打开。
echo 如已关联到其它程序，可在 设置 → 默认应用 里改回。
pause
