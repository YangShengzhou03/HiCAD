Option Explicit
' Office -> PDF via COM, invoked by wscript.exe //B (no console, no PowerShell).
Dim fso, wmi, before, inputFile, outputFile, kind, app, doc, p

Set fso = CreateObject("Scripting.FileSystemObject")
Set wmi = GetObject("winmgmts:\\.\root\cimv2")
Set before = CreateObject("Scripting.Dictionary")
For Each p In wmi.ExecQuery("SELECT ProcessId FROM Win32_Process WHERE Name='WINWORD.EXE' OR Name='EXCEL.EXE' OR Name='POWERPNT.EXE'")
  before(CStr(p.ProcessId)) = True
Next

If WScript.Arguments.Count < 3 Then WScript.Quit 2
inputFile = WScript.Arguments(0)
outputFile = WScript.Arguments(1)
kind = LCase(WScript.Arguments(2))
On Error Resume Next

If kind = "word" Then
  Set app = CreateObject("Word.Application")
  If Err.Number = 0 Then
    app.Visible = False
    app.DisplayAlerts = 0
    Set doc = app.Documents.Open(inputFile, False, True)
    If Err.Number = 0 Then doc.SaveAs2 outputFile, 17
    If Err.Number = 0 Then doc.Close False
    app.Quit
  End If
ElseIf kind = "excel" Then
  Set app = CreateObject("Excel.Application")
  If Err.Number = 0 Then
    app.Visible = False
    app.DisplayAlerts = False
    Set doc = app.Workbooks.Open(inputFile, 0, True)
    If Err.Number = 0 Then doc.ExportAsFixedFormat 0, outputFile
    If Err.Number = 0 Then doc.Close False
    app.Quit
  End If
ElseIf kind = "ppt" Then
  Set app = CreateObject("PowerPoint.Application")
  If Err.Number = 0 Then
    Set doc = app.Presentations.Open(inputFile, True, False, False)
    If Err.Number = 0 Then doc.SaveAs outputFile, 32
    If Err.Number = 0 Then doc.Close
    app.Quit
  End If
Else
  WScript.Quit 3
End If

Set doc = Nothing
Set app = Nothing
WScript.Sleep 1200

' Only terminate Office automation processes started by this conversion, never pre-existing user documents.
For Each p In wmi.ExecQuery("SELECT ProcessId FROM Win32_Process WHERE Name='WINWORD.EXE' OR Name='EXCEL.EXE' OR Name='POWERPNT.EXE'")
  If Not before.Exists(CStr(p.ProcessId)) Then
    p.Terminate
  End If
Next

If fso.FileExists(outputFile) Then
  WScript.Quit 0
Else
  WScript.Quit 5
End If
