@echo off
chcp 65001 >nul
setlocal
echo 正在取消 HiCAD 的文件关联...
for %%E in (dwg dxf dsn dsa art gbr ger stp step igs iges cdr) do (
  reg delete "HKCU\Software\Classes\.%%E" /f >nul 2>nul
  reg delete "HKCU\Software\Classes\HiCAD.%%E" /f >nul 2>nul
)
echo 完成。
pause
