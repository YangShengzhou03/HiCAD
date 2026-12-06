Option Explicit
' HiCAD launcher. Double-clicking a drawing runs this with the file as %1, so the path is
' forwarded to the node launcher which either reuses the running window or starts one.
Dim sh, fso, root, arg, i, cmd
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
root = fso.GetParentFolderName(fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName)))
If Not fso.FileExists(root & "\backend\dist\server\launcher.js") Then root = "E:\HiCAD"
sh.CurrentDirectory = root

cmd = "node backend\dist\server\launcher.js --app-dir dist"
For i = 0 To WScript.Arguments.Count - 1
  arg = WScript.Arguments(i)
  If Len(arg) > 0 Then cmd = cmd & " --open " & Chr(34) & arg & Chr(34)
Next

On Error Resume Next
sh.Run cmd, 0, False
If Err.Number <> 0 Then
  MsgBox "HiCAD failed to start. Run HiCAD.cmd to see details.", vbExclamation, "HiCAD"
End If
