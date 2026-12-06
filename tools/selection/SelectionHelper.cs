// Windows-only selection bridge. No user text is persisted or logged.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Automation;
using System.Windows.Forms;

class SelectionHelper {
    [StructLayout(LayoutKind.Sequential)] public struct Point { public int X,Y; }
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point point);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr window,uint flags);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window,out uint pid);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr window,StringBuilder name,int max);
    [DllImport("user32.dll")] static extern uint GetClipboardSequenceNumber();
    [DllImport("user32.dll")] static extern IntPtr GetClipboardOwner();
    [DllImport("user32.dll")] static extern uint GetDoubleClickTime();
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern IntPtr MonitorFromPoint(Point point,uint flags);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern bool GetMonitorInfo(IntPtr monitor,ref MonitorInfo info);
    [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr window);
    [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr window,IntPtr dc);
    [DllImport("gdi32.dll")] static extern bool BitBlt(IntPtr destination,int x,int y,int width,int height,IntPtr source,int left,int top,uint operation);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll",SetLastError=true)] static extern bool SetWindowPos(IntPtr window,IntPtr insertAfter,int x,int y,int width,int height,uint flags);
    [DllImport("user32.dll",SetLastError=true)] static extern IntPtr SetWindowsHookEx(int id,MouseHook callback,IntPtr module,uint thread);
    [DllImport("user32.dll")] static extern bool UnhookWindowsHookEx(IntPtr hook);
    [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr hook,int code,UIntPtr message,IntPtr data);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern IntPtr GetModuleHandle(string name);
    delegate IntPtr MouseHook(int code,UIntPtr message,IntPtr data);
    [StructLayout(LayoutKind.Sequential)] struct MouseEvent {public Point point;public uint mouseData,flags,time;public UIntPtr extra;}
    [StructLayout(LayoutKind.Sequential)] struct MonitorRect {public int left,top,right,bottom;}
    [StructLayout(LayoutKind.Sequential)] struct MonitorInfo {public int size;public MonitorRect monitor,work;public uint flags;}
    [StructLayout(LayoutKind.Sequential)] struct Input { public uint type; public InputData data; }
    [StructLayout(LayoutKind.Explicit)] struct InputData { [FieldOffset(0)] public MouseInput mouse; [FieldOffset(0)] public KeyInput key; }
    [StructLayout(LayoutKind.Sequential)] struct MouseInput { public int x,y;public uint mouseData,flags,time;public UIntPtr extra; }
    [StructLayout(LayoutKind.Sequential)] struct KeyInput { public ushort vk,scan;public uint flags,time;public UIntPtr extra; }
    [DllImport("user32.dll",SetLastError=true)] static extern uint SendInput(uint count,Input[] inputs,int size);
    static readonly JavaScriptSerializer Json=new JavaScriptSerializer();
    static void Emit(object value){Console.WriteLine(Json.Serialize(value));Console.Out.Flush();}
    static bool Down(int key){return (GetAsyncKeyState(key)&0x8000)!=0;}
    static bool Target(IntPtr hwnd){return hwnd!=IntPtr.Zero&&hwnd==GetForegroundWindow();}
    static string Class(IntPtr hwnd){var b=new StringBuilder(256);GetClassName(hwnd,b,256);return b.ToString();}
    static string Text(AutomationElement element,out bool password){
        password=false;
        for(int n=0;element!=null&&n<5;n++,element=TreeWalker.ControlViewWalker.GetParent(element)){
            if(element.Current.IsPassword){password=true;return null;}
            object pattern;
            if(element.TryGetCurrentPattern(TextPattern.Pattern,out pattern)){
                var ranges=((TextPattern)pattern).GetSelection();
                if(ranges.Length>0){var value=ranges[0].GetText(6001);if(!String.IsNullOrWhiteSpace(value))return value;}
            }
        }
        return null;
    }
    static void ReadUia(IntPtr hwnd,int x,int y){
        // This process can be killed independently if a target's COM provider hangs.
        bool password=false;string text=null;
        var focused=AutomationElement.FocusedElement;
        if(focused!=null){if(focused.Current.IsPassword){Emit(new {blocked=true});return;}
            uint pid;GetWindowThreadProcessId(hwnd,out pid);
            if(focused.Current.ProcessId==pid)text=Text(focused,out password);
        }
        if(password){Emit(new {blocked=true});return;}
        if(String.IsNullOrWhiteSpace(text)){
            var at=AutomationElement.FromPoint(new System.Windows.Point(x,y));
            uint pid;GetWindowThreadProcessId(hwnd,out pid);
            if(at!=null&&at.Current.ProcessId==pid)text=Text(at,out password);
        }
        Emit(new {text=Target(hwnd)?text:null,blocked=password});
    }
    static bool Terminal(IntPtr hwnd){
        string cls=Class(hwnd);
        if(cls=="ConsoleWindowClass"||cls=="CASCADIA_HOSTING_WINDOW_CLASS"||cls=="mintty"||cls=="PuTTY")return true;
        uint id;GetWindowThreadProcessId(hwnd,out id);
        try{string name=Process.GetProcessById((int)id).ProcessName.ToLowerInvariant();return name.Contains("terminal")||name=="cmd"||name=="powershell"||name=="pwsh"||name=="conemu64"||name=="wezterm-gui";}catch{return true;}
    }
    static void Copy(IntPtr hwnd){
        // Never inject Ctrl+C into terminals (it can interrupt a running command).
        if(!Target(hwnd)||Terminal(hwnd)||Down(1)||Down(17)||Down(18)||Down(91)||Down(92)){Emit(new {text=(string)null,skipped=true});return;}
        if(Down(16)){Emit(new {text=(string)null,retryable=true});return;}
        uint before=GetClipboardSequenceNumber();
        var backup=new DataObject();var original=Clipboard.GetDataObject();
        if(original!=null){
            foreach(var format in original.GetFormats(false)){
                var data=original.GetData(format,false);
                // Fail closed instead of overwriting formats we cannot preserve.
                if(data==null)throw new Exception("Clipboard backup unavailable");
                var stream=data as MemoryStream;if(stream!=null)data=new MemoryStream(stream.ToArray());
                backup.SetData(format,false,data);
            }
        }
        if(!Target(hwnd)||Down(1)||Down(16)||Down(17)||Down(18)||Down(91)||Down(92)||GetClipboardSequenceNumber()!=before){Emit(new {text=(string)null,skipped=true});return;}
        var keys=new Input[4];ushort[] vk={17,67,67,17};
        for(int i=0;i<4;i++){keys[i].type=1;keys[i].data.key=new KeyInput{vk=vk[i],flags=(uint)(i>=2?2:0)};}
        if(SendInput(4,keys,Marshal.SizeOf(typeof(Input)))!=4){Emit(new {text=(string)null,skipped=true});return;}
        // A reader can publish clipboard formats in multiple steps. Read the
        // completed update instead of the first sequence change.
        uint captured=before;int stable=0;IntPtr copyOwner=IntPtr.Zero;
        for(int i=0;i<45&&stable<4&&Target(hwnd);i++){
            Thread.Sleep(15);
            uint current=GetClipboardSequenceNumber();
            if(current!=before){
                var owner=GetClipboardOwner();
                if(owner==IntPtr.Zero||(copyOwner!=IntPtr.Zero&&owner!=copyOwner)){
                    Emit(new {text=(string)null,skipped=true});return;
                }
                copyOwner=owner;
            }
            stable=current!=before&&current==captured?stable+1:0;
            captured=current;
        }
        string text=null;bool restored=false;
        if(captured!=before&&stable>=4&&Target(hwnd)){
            try{
                if(GetClipboardSequenceNumber()==captured&&GetClipboardOwner()==copyOwner&&Clipboard.ContainsText()){
                    string candidate=Clipboard.GetText();
                    if(GetClipboardSequenceNumber()==captured&&GetClipboardOwner()==copyOwner)text=candidate;
                }
            }
            finally{
                // Do not replace a newer clipboard written by the user/app.
                if(GetClipboardSequenceNumber()==captured&&GetClipboardOwner()==copyOwner){if(original==null)Clipboard.Clear();else Clipboard.SetDataObject(backup,true,3,30);restored=true;}
            }
        }
        Emit(new {text=text,skipped=false,restored=restored,retryable=(captured==before||restored&&String.IsNullOrWhiteSpace(text))&&Target(hwnd)});
    }
    static bool Moved(Point start,Point now){
        return Math.Abs(now.X-start.X)>=3||Math.Abs(now.Y-start.Y)>=3;
    }
    static void RaisePopup(IntPtr hwnd,int owner){
        uint pid;GetWindowThreadProcessId(hwnd,out pid);
        if(pid!=(uint)owner||GetAncestor(hwnd,2)!=hwnd||!IsWindowVisible(hwnd)){Emit(new {raised=false});return;}
        // Set the native layer without changing focus, geometry, or the
        // window framework's pending activation and positioning messages.
        const uint NoSize=0x1,NoMove=0x2,NoActivate=0x10,NoOwnerZOrder=0x200,NoSendChanging=0x400;
        Emit(new {raised=SetWindowPos(hwnd,new IntPtr(-1),0,0,0,0,NoSize|NoMove|NoActivate|NoOwnerZOrder|NoSendChanging)});
    }
    static void CaptureMonitor(Point at){
        // Per-monitor V2 yields physical coordinates, even left of the primary display.
        if(!SetProcessDpiAwarenessContext(new IntPtr(-4)))throw new InvalidOperationException();
        var monitor=MonitorFromPoint(at,0);
        var info=new MonitorInfo{size=Marshal.SizeOf(typeof(MonitorInfo))};
        if(monitor==IntPtr.Zero||!GetMonitorInfo(monitor,ref info))throw new InvalidOperationException();
        var bounds=info.monitor;
        int width=bounds.right-bounds.left,height=bounds.bottom-bounds.top;
        if(width<1||height<1||(long)width*height>40000000)throw new InvalidOperationException();
        using(var bitmap=new Bitmap(width,height,PixelFormat.Format24bppRgb)){
            using(var graphics=Graphics.FromImage(bitmap)){
                var desktop=GetDC(IntPtr.Zero);
                if(desktop==IntPtr.Zero)throw new InvalidOperationException();
                try{
                    var destination=graphics.GetHdc();
                    try{
                        const uint SourceCopy=0x00CC0020,CaptureLayeredWindows=0x40000000;
                        if(!BitBlt(destination,0,0,width,height,desktop,bounds.left,bounds.top,SourceCopy|CaptureLayeredWindows))
                            throw new InvalidOperationException();
                    }finally{graphics.ReleaseHdc(destination);}
                }finally{ReleaseDC(IntPtr.Zero,desktop);}
            }
            if(IsBlankCapture(bitmap))throw new InvalidOperationException();
            using(var output=Console.OpenStandardOutput())bitmap.Save(output,ImageFormat.Png);
        }
    }
    static bool IsBlankCapture(Bitmap bitmap){
        var pixels=bitmap.LockBits(new Rectangle(0,0,bitmap.Width,bitmap.Height),ImageLockMode.ReadOnly,PixelFormat.Format24bppRgb);
        try{
            var row=new byte[bitmap.Width*3];
            for(int y=0;y<bitmap.Height;y++){
                Marshal.Copy(IntPtr.Add(pixels.Scan0,y*pixels.Stride),row,0,row.Length);
                foreach(byte channel in row)if(channel!=0)return false;
            }
            return true;
        }finally{bitmap.UnlockBits(pixels);}
    }
    static void Watch(int[] exclude){
        const uint Move=0x0200,LeftDown=0x0201,LeftUp=0x0202,RightDown=0x0204,MiddleDown=0x0207;
        var doubleClickSize=SystemInformation.DoubleClickSize;
        var doubleClickTime=GetDoubleClickTime();
        bool drag=false;Point start=new Point(),lastRelease=new Point();
        IntPtr origin=IntPtr.Zero,lastOrigin=IntPtr.Zero;uint lastTime=0;
        var events=new Queue<object>();
        MouseHook callback=(code,message,pointer)=>{
            if(code==0){
                uint kind=message.ToUInt32();
                if(kind==LeftDown||kind==LeftUp||kind==RightDown||kind==MiddleDown||(kind==Move&&origin!=IntPtr.Zero&&!drag)){
                    var input=(MouseEvent)Marshal.PtrToStructure(pointer,typeof(MouseEvent));Point now=input.point;
                    if(kind==LeftDown||kind==RightDown||kind==MiddleDown)
                        events.Enqueue(new {kind="pointer-down",x=now.X,y=now.Y});
                    if(kind==LeftDown){
                        var hit=WindowFromPoint(now);
                        origin=GetAncestor(hit,2);if(origin==IntPtr.Zero)origin=hit;
                        start=now;drag=false;
                    }else if(kind==Move){drag=Moved(start,now);}
                    else if(kind==LeftUp&&origin!=IntPtr.Zero){
                        drag=drag||Moved(start,now);
                        bool twice=lastOrigin==origin&&unchecked(input.time-lastTime)<doubleClickTime&&
                            Math.Abs(lastRelease.X-now.X)<=doubleClickSize.Width/2&&Math.Abs(lastRelease.Y-now.Y)<=doubleClickSize.Height/2;
                        if(drag||twice){
                            uint pid;GetWindowThreadProcessId(origin,out pid);
                            if(pid!=0&&Array.IndexOf(exclude,(int)pid)<0&&!Down(18)&&!Down(17)&&!Down(91))
                                events.Enqueue(new {kind="selection",hwnd=origin.ToInt64().ToString(),x=now.X,y=now.Y,pid=pid});
                        }
                        lastTime=input.time;lastRelease=now;lastOrigin=drag||twice?IntPtr.Zero:origin;origin=IntPtr.Zero;
                    }
                }
            }
            return CallNextHookEx(IntPtr.Zero,code,message,pointer);
        };
        using(var parent=Process.GetProcessById(exclude[0]))
        using(var pump=new System.Windows.Forms.Timer{Interval=20}){
            var hook=SetWindowsHookEx(14,callback,GetModuleHandle(null),0);
            if(hook==IntPtr.Zero)throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
            try{
                pump.Tick+=(sender,args)=>{
                    if(parent.HasExited){Application.ExitThread();return;}
                    while(events.Count>0)Emit(events.Dequeue());
                };
                pump.Start();Application.Run();
            }finally{UnhookWindowsHookEx(hook);GC.KeepAlive(callback);}
        }
    }
    [STAThread] static void Main(string[] args){
        if(args.Length>0&&args[0]=="watch-system"){
            Console.OutputEncoding=new UTF8Encoding(false);
            try{SystemStatusWatcher.Run(Int32.Parse(args[1]));}
            catch{Environment.ExitCode=1;}
            return;
        }
        if(args.Length>0&&args[0]=="capture-monitor"){
            try{CaptureMonitor(new Point{X=Int32.Parse(args[1]),Y=Int32.Parse(args[2])});}
            catch{Environment.ExitCode=1;}
            return;
        }
        Console.OutputEncoding=new UTF8Encoding(false);SetProcessDPIAware();
        try{
            if(args[0]=="watch"){Watch(Array.ConvertAll(args[1].Split(','),Int32.Parse));return;}
            var hwnd=new IntPtr(Int64.Parse(args[1]));
            if(args[0]=="raise-popup"){RaisePopup(hwnd,Int32.Parse(args[2]));return;}
            if(!Target(hwnd)){Emit(new {text=(string)null});return;}
            if(args[0]=="uia")ReadUia(hwnd,Int32.Parse(args[2]),Int32.Parse(args[3]));
            else if(args[0]=="copy")Copy(hwnd);
        }catch{Emit(new {text=(string)null,error="unavailable"});}
    }
}
