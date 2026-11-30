' Beans 音乐桌面端启动器
' 1) 后台启动本地服务  2) 用 Edge 的应用窗口打开，看起来就是一个独立桌面应用
Option Explicit

Dim shell, fso, here, appRoot, port, edge, userData, target, i
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

here = fso.GetParentFolderName(WScript.ScriptFullName)
appRoot = fso.GetParentFolderName(here)
port = "17866"
target = "http://127.0.0.1:" & port
userData = shell.ExpandEnvironmentStrings("%APPDATA%") & "\BeansMusic\edge-profile"

' 后台启动 Node 服务（窗口隐藏）
shell.Run "node """ & appRoot & "\server.js""", 0, False

' 等服务起来
WScript.Sleep 1600

edge = ""
Dim candidates(1)
candidates(0) = shell.ExpandEnvironmentStrings("%ProgramFiles(x86)%") & "\Microsoft\Edge\Application\msedge.exe"
candidates(1) = shell.ExpandEnvironmentStrings("%ProgramFiles%") & "\Microsoft\Edge\Application\msedge.exe"
For i = 0 To 1
  If fso.FileExists(candidates(i)) Then
    edge = candidates(i)
    Exit For
  End If
Next

If edge = "" Then
  ' 没找到 Edge 就用默认浏览器
  shell.Run """" & target & """", 1, False
Else
  shell.Run """" & edge & """ --app=" & target & " --window-size=1280,840 --user-data-dir=""" & userData & """ --no-first-run --no-default-browser-check", 1, False
End If
