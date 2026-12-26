// Windows-only launcher for Playwright's disposable simulator calendar browser.
// Keep Chrome's normal rendering mode and pipe transport, but give its windows
// a separate desktop. Never switch the operator's desktop or adopt their profile.
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

internal static class SimulatorCalendarChrome
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct StartupInfo
    {
        public int size;
        public IntPtr reserved;
        public IntPtr desktop;
        public IntPtr title;
        public uint x, y, width, height, columns, rows, fill, flags;
        public ushort show, reservedSize;
        public IntPtr reservedData, stdin, stdout, stderr;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ProcessInfo
    {
        public IntPtr process, thread;
        public uint processId, threadId;
    }

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr CreateDesktop(string name, IntPtr device, IntPtr mode, uint flags, uint access, IntPtr security);
    [DllImport("user32.dll")]
    private static extern bool CloseDesktop(IntPtr desktop);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern void GetStartupInfo(out StartupInfo startup);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern bool CreateProcess(string application, StringBuilder command, IntPtr processSecurity,
        IntPtr threadSecurity, bool inherit, uint flags, IntPtr environment, string directory,
        ref StartupInfo startup, out ProcessInfo child);
    [DllImport("kernel32.dll")]
    private static extern uint WaitForSingleObject(IntPtr handle, uint timeout);
    [DllImport("kernel32.dll")]
    private static extern bool GetExitCodeProcess(IntPtr process, out int code);
    [DllImport("kernel32.dll")]
    private static extern bool CloseHandle(IntPtr handle);

    private static bool IsCalendarProfile(string[] args)
    {
        const string flag = "--user-data-dir=";
        string[] profiles = Array.FindAll(args, a => a.StartsWith(flag, StringComparison.OrdinalIgnoreCase));
        if (profiles.Length != 1) return false;
        string path = Path.GetFullPath(profiles[0].Substring(flag.Length));
        return String.Equals(Path.GetDirectoryName(path), Path.GetTempPath().TrimEnd(Path.DirectorySeparatorChar),
            StringComparison.OrdinalIgnoreCase) &&
            Path.GetFileName(path).StartsWith("tee-time-public-browser-", StringComparison.Ordinal);
    }

    private static int Main(string[] args)
    {
        string chrome = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
            @"Google\Chrome\Application\chrome.exe");
        if (!File.Exists(chrome) || !Array.Exists(args, a => a == "--remote-debugging-pipe") ||
            !IsCalendarProfile(args)) return 1;
        // Retain Playwright's original command-line quoting after the executable.
        string raw = Environment.CommandLine;
        int end = raw.StartsWith("\"") ? raw.IndexOf('"', 1) + 1 : raw.IndexOf(' ');
        if (end <= 0 || end >= raw.Length || raw[end] != ' ') return 1;
        var command = new StringBuilder("\"" + chrome + "\"" + raw.Substring(end));
        string name = "TeeTimeSpotCalendar-" + Guid.NewGuid().ToString("N");
        const uint DesktopCreateWindow = 0x0002;
        IntPtr desktop = CreateDesktop(name, IntPtr.Zero, IntPtr.Zero, 0, DesktopCreateWindow, IntPtr.Zero);
        if (desktop == IntPtr.Zero) return 1;
        try
        {
            // The inherited startup data includes Playwright's two Chrome pipes.
            StartupInfo startup;
            GetStartupInfo(out startup);
            ProcessInfo child;
            startup.desktop = Marshal.StringToHGlobalUni(name);
            try
            {
                if (!CreateProcess(chrome, command, IntPtr.Zero, IntPtr.Zero, true, 0, IntPtr.Zero,
                    null, ref startup, out child)) return 1;
            }
            finally { Marshal.FreeHGlobal(startup.desktop); }
            CloseHandle(child.thread);
            try
            {
                int code;
                return WaitForSingleObject(child.process, uint.MaxValue) == 0 &&
                    GetExitCodeProcess(child.process, out code) ? code : 1;
            }
            finally { CloseHandle(child.process); }
        }
        finally { CloseDesktop(desktop); }
    }
}
