@echo off
chcp 65001 >nul

echo Dang khoi dong MathEditPlus Server (Cong 5055 - TikZ, File History, Discord/Gmail)...
cd /d "E:\Download\VDII\MathEditPlus"
start "MathEditPlus Server" python server.py
timeout /t 1 >nul

echo Dang mo 1 cua so Chrome duy nhat: Sheet + LotusLMS + 1 Gemini (hay bam icon Extension MathEditPlus de ghim Side Panel)...
start chrome --new-window --disable-background-timer-throttling --disable-renderer-backgrounding --window-position=20,20 --window-size=1400,860 --profile-directory="Profile 5" ^
 "https://docs.google.com/spreadsheets/d/11qQUShH6VodnRmDTRX3k0y2hutwvAgPJcq89us1qkzQ/edit?gid=0#gid=0" ^
 "https://aeglobal.lotuslms.com/admin/content-manager/folder/690173da0de3cd4f2808c80e" ^
 "https://gemini.google.com/app?hl=vi"

exit
