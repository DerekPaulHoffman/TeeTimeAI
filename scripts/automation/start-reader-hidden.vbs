Option Explicit
' Start only the named course jobs. A -WindowStyle Hidden
' PowerShell action can still activate Windows Terminal before the shell runs.
Dim shell, files, folder, script, command
If WScript.Arguments.Count <> 1 Then WScript.Quit 2
Set shell = CreateObject("WScript.Shell")
Set files = CreateObject("Scripting.FileSystemObject")
folder = files.GetParentFolderName(WScript.ScriptFullName)
Select Case WScript.Arguments(0)
  Case "update"
    script = files.BuildPath(folder, "update-local-reader.mjs")
  Case "read"
    script = files.BuildPath(folder, "background-reader.mjs")
  Case "verify"
    script = shell.ExpandEnvironmentStrings("%USERPROFILE%") & "\.codex\automations\tee-time-spot-course-support-responder\outdoor-recovery.cjs"
  Case Else
    WScript.Quit 2
End Select
If Not files.FileExists(script) Then WScript.Quit 3
command = """C:\Program Files\nodejs\node.exe"" """ & script & """"
If WScript.Arguments(0) = "verify" Then command = command & " --scheduled"
WScript.Quit shell.Run(command, 0, True)
