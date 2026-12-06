using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Web.Script.Serialization;
using System.Windows.Forms;

sealed class SystemStatusWatcher : NativeWindow, IDisposable {
    const int DeviceChange = 0x0219;
    const int PowerBroadcast = 0x0218;
    const int ParentExited = 0x8001;
    const int RefreshSoonMs = 250;
    const int FallbackMs = 12000;
    const uint RemovableDrive = 2;

    [StructLayout(LayoutKind.Sequential)]
    struct PowerStatus {
        public byte ACLineStatus, BatteryFlag, BatteryLifePercent, SystemStatusFlag;
        public uint BatteryLifeTime, BatteryFullLifeTime;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetSystemPowerStatus(out PowerStatus status);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern uint GetLogicalDrives();
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    static extern uint GetDriveTypeW(string rootPath);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern bool PostMessage(IntPtr window, int message, IntPtr wParam, IntPtr lParam);

    readonly ApplicationContext context = new ApplicationContext();
    readonly Timer refresh = new Timer { Interval = FallbackMs };
    readonly JavaScriptSerializer json = new JavaScriptSerializer();
    string previous;

    SystemStatusWatcher() {
        // A hidden top-level window receives volume and power broadcasts.
        CreateHandle(new CreateParams { Caption = "Yuki system status", Style = unchecked((int)0x80000000) });
        refresh.Tick += (sender, args) => {
            try { Publish(); }
            catch {
                // Let the host restore its fallback, including after a broken pipe.
                Environment.ExitCode = 1;
                context.ExitThread();
            }
        };
    }

    public static void Run(int parentPid) {
        using (var parent = Process.GetProcessById(parentPid))
        using (var watcher = new SystemStatusWatcher()) {
            IntPtr handle = watcher.Handle;
            EventHandler onExit = (sender, args) => PostMessage(handle, ParentExited, IntPtr.Zero, IntPtr.Zero);
            parent.Exited += onExit;
            try {
                parent.EnableRaisingEvents = true;
                if (parent.HasExited) return;
                watcher.Publish();
                watcher.refresh.Start();
                Application.Run(watcher.context);
            } finally {
                parent.Exited -= onExit;
            }
        }
    }

    protected override void WndProc(ref Message message) {
        if (message.Msg == ParentExited) {
            context.ExitThread();
            return;
        }
        if (message.Msg == DeviceChange || message.Msg == PowerBroadcast) {
            // Allow Windows to finish reporting the volume or new power state.
            if (refresh.Interval != RefreshSoonMs) refresh.Interval = RefreshSoonMs;
        }
        base.WndProc(ref message);
    }

    void Publish() {
        if (refresh.Interval != FallbackMs) refresh.Interval = FallbackMs;
        uint attached = GetLogicalDrives();
        if (attached == 0) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
        var drives = new List<string>();
        for (int index = 0; index < 26; index++) {
            if ((attached & (1u << index)) == 0) continue;
            string letter = ((char)('A' + index)) + ":";
            if (GetDriveTypeW(letter + "\\") == RemovableDrive) drives.Add(letter);
        }
        PowerStatus power;
        if (!GetSystemPowerStatus(out power)) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
        bool available = power.BatteryFlag == 255 ? power.BatteryLifePercent <= 100 : (power.BatteryFlag & 128) == 0;
        int? percent = available && power.BatteryLifePercent <= 100 ? (int?)power.BatteryLifePercent : null;
        int? status = available ? BatteryStatus(power) : null;
        string payload = json.Serialize(new { battery = new { available, percent, status }, drives });
        if (payload == previous) return;
        Console.WriteLine(payload);
        Console.Out.Flush();
        previous = payload;
    }

    static int? BatteryStatus(PowerStatus power) {
        if (power.BatteryFlag != 255) {
            if ((power.BatteryFlag & 8) != 0) return 6;
            if ((power.BatteryFlag & 4) != 0) return 5;
            if ((power.BatteryFlag & 2) != 0) return 4;
        }
        if (power.ACLineStatus == 1) return 2;
        return power.ACLineStatus == 0 ? (int?)1 : null;
    }

    public void Dispose() {
        refresh.Dispose();
        DestroyHandle();
        context.Dispose();
    }
}
