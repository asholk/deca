using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Windows.Forms;
using Microsoft.Win32;

internal static class Setup {
    const string Key = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\DECA";
    const string Run = @"Software\Microsoft\Windows\CurrentVersion\Run";
    static readonly string Local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
    static readonly string Home = Path.Combine(Local,"Programs","DECA");
    static readonly string App = Path.Combine(Home,"DECA.exe");
    static readonly string Bin = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),".local","bin");
    static readonly string Cache = Path.Combine(Local,"DECA","Installer");
    static readonly string CachedSetup = Path.Combine(Cache,"DECA-Setup-v2.exe");
    static readonly string Link = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs),"DECA.lnk");
    static string Quote(string s) { return "\"" + s + "\""; }
    static void Put(Stream input,string target,bool replace=true) {
        string tmp=target+"."+Guid.NewGuid().ToString("N")+".tmp";
        try {
            using(var output = new FileStream(tmp,FileMode.CreateNew,FileAccess.Write,FileShare.None)) {
                input.CopyTo(output); output.Flush(true);
            }
            if(replace && File.Exists(target)) File.Replace(tmp,target,null); else File.Move(tmp,target);
        } finally { if(File.Exists(tmp)) File.Delete(tmp); }
    }
    static Stream Resource(string name) {
        var stream=Assembly.GetExecutingAssembly().GetManifestResourceStream(name);
        if(stream==null || stream.Length==0)
            throw new InvalidDataException("Invalid package resource: "+name);
        return stream;
    }
    static Stream Payload(string name) {
        var stream=Resource(name);
        try {
            if(name.StartsWith("deca.") &&
               (stream.Length<65536 || stream.ReadByte()!=77 || stream.ReadByte()!=90))
                throw new InvalidDataException("Invalid executable: "+name);
            stream.Position=0;
            using(var sha=SHA256.Create())
            using(var manifest=new StreamReader(Resource("deca.sha256"))) {
                string expected=name+" "+BitConverter.ToString(sha.ComputeHash(stream)).Replace("-","");
                string line;
                while((line=manifest.ReadLine())!=null) {
                    if(line==expected) { stream.Position=0; return stream; }
                }
            }
            throw new InvalidDataException("Package checksum mismatch: "+name);
        } catch { stream.Dispose(); throw; }
    }
    static void Verify() {
        foreach(string name in new[]{"deca.desktop","deca.daemon","deca.orbit","deca.argolink",
                "telegram_client.py","login_window.py","deca-icon.png","telegram-requirements.txt"})
            using(Payload(name)) {}
    }
    [DllImport("user32.dll",CharSet=CharSet.Unicode)]
    static extern IntPtr SendMessageTimeout(IntPtr hwnd,uint msg,IntPtr wparam,string lparam,
                                            uint flags,uint timeout,out IntPtr result);
    static void AddUserBin() {
        // Keep unexpanded references such as %USERPROFILE% intact.
        using(var key=Registry.CurrentUser.CreateSubKey("Environment")) {
            var raw=key.GetValue("Path",null,RegistryValueOptions.DoNotExpandEnvironmentNames);
            var path=raw as string ?? "";
            foreach(var entry in path.Split(';'))
                if(String.Equals(Environment.ExpandEnvironmentVariables(entry.Trim().Trim('"')).TrimEnd('\\'),
                                 Bin,StringComparison.OrdinalIgnoreCase)) return;
            var kind=raw==null ? RegistryValueKind.ExpandString : key.GetValueKind("Path");
            key.SetValue("Path",path.Length==0 ? Bin : path.TrimEnd(';')+";"+Bin,kind);
        }
        // WM_SETTINGCHANGE makes Explorer pass the new PATH to fresh terminals.
        IntPtr result;
        SendMessageTimeout(new IntPtr(0xffff),0x1a,IntPtr.Zero,"Environment",2,1000,out result);
    }
    static void Python(string exe,string args,string folder) {
        var info=new ProcessStartInfo(exe,"-I "+args) {
            CreateNoWindow=true, UseShellExecute=false, WorkingDirectory=folder
        };
        using(var process=Process.Start(info)) {
            process.WaitForExit();
            if(process.ExitCode!=0)
                throw new InvalidOperationException("Orbit Telegram needs Python 3.10+, tkinter, pip and a connection to PyPI.");
        }
    }
    static void Telegram() {
        string folder=Path.Combine(Local,"Orbit");
        string venv=Path.Combine(folder,"telegram-venv");
        string python=Path.Combine(venv,"Scripts","python.exe");
        Directory.CreateDirectory(folder);
        if(!File.Exists(python)) {
            string interpreter=null;
            foreach(var entry in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(';')) {
                string dir=entry.Trim().Trim('"');
                if(!Path.IsPathRooted(dir)) continue;
                string candidate=Path.Combine(dir,"python.exe");
                if(File.Exists(candidate) && new FileInfo(candidate).Length>0) {
                    interpreter=candidate; break;
                }
            }
            if(interpreter==null)
                throw new InvalidOperationException("Install Python 3.10+ with tkinter and pip on PATH, then restart DECA.");
            Python(interpreter,"-m venv "+Quote(venv),folder);
        }
        Python(python,"-c \"import sys,tkinter; sys.exit(sys.version_info < (3,10))\"",folder);
        string requirements=Path.Combine(folder,"requirements-"+Guid.NewGuid().ToString("N")+".txt");
        try {
            using(var input=Payload("telegram-requirements.txt")) Put(input,requirements,false);
            Python(python,"-m pip --isolated --disable-pip-version-check install --no-input --no-deps "+
                   "--index-url https://pypi.org/simple -r "+Quote(requirements),folder);
            Python(python,"-c \"import telethon,PySide6.QtSvg,PySide6.QtWidgets\"",folder);
        } finally { if(File.Exists(requirements)) File.Delete(requirements); }
        foreach(string name in new[]{"deca-icon.png","login_window.py","telegram_client.py"}) {
            string target=Path.Combine(folder,name);
            if(!File.Exists(target)) using(var input=Payload(name)) Put(input,target,false);
        }
    }
    static void Component(string id) {
        string file;
        switch(id) {
            case "daemon": file="orbit-core.exe"; break;
            case "orbit": file="orbit.exe"; break;
            case "argolink": file="orbit-media.exe"; break;
            case "telegram": Telegram(); return;
            default: throw new ArgumentException("Unknown DECA component.");
        }
        Directory.CreateDirectory(Bin);
        string target=Path.Combine(Bin,file);
        if(!File.Exists(target)) using(var input=Payload("deca."+id)) Put(input,target,false);
        if(id=="orbit") AddUserBin();
    }
    static void Shortcut() {
        Directory.CreateDirectory(Path.GetDirectoryName(Link));
        Type t=Type.GetTypeFromProgID("WScript.Shell",true);
        dynamic shell=Activator.CreateInstance(t);
        dynamic item=shell.CreateShortcut(Link);
        try {
            item.TargetPath=App; item.WorkingDirectory=Home; item.IconLocation=App+",0";
            item.Description="DECA"; item.Save();
        } finally {
            Marshal.FinalReleaseComObject(item);
            Marshal.FinalReleaseComObject(shell);
        }
    }
    static bool HasWebView() {
        const string client=@"\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";
        foreach(var root in new[]{@"HKEY_CURRENT_USER\Software",@"HKEY_LOCAL_MACHINE\Software\WOW6432Node"}) {
            Version version;
            if(Version.TryParse(Registry.GetValue(root+client,"pv",null) as string,out version)
                && version>new Version(0,0,0,0)) return true;
        }
        return false;
    }
    static void Launch() {
        if(HasWebView()) {
            Process.Start(new ProcessStartInfo(App) { WorkingDirectory=Home, UseShellExecute=false });
            return;
        }
        var choice=MessageBox.Show(
            "DECA is installed. It needs the Microsoft Edge WebView2 Runtime to open.\n\n"+
            "Open Microsoft's download page? Install the Evergreen Runtime, then open DECA from Start.",
            "DECA Setup",MessageBoxButtons.YesNo,MessageBoxIcon.Information);
        if(choice==DialogResult.Yes)
            Process.Start("https://developer.microsoft.com/microsoft-edge/webview2/#download");
    }
    static void Install() {
        string self=Assembly.GetExecutingAssembly().Location;
        Directory.CreateDirectory(Home); Directory.CreateDirectory(Cache);
        using(var desktop=Payload("deca.desktop")) Put(desktop,App);
        if(!String.Equals(self,CachedSetup,StringComparison.OrdinalIgnoreCase))
            using(var input=File.OpenRead(self)) Put(input,CachedSetup);
        Shortcut();
        using(var k=Registry.CurrentUser.CreateSubKey(Key)) {
            k.SetValue("DisplayName","DECA"); k.SetValue("DisplayVersion","0.1.0");
            k.SetValue("InstallLocation",Home); k.SetValue("DisplayIcon",App+",0");
            k.SetValue("UninstallString",Quote(CachedSetup)+" --uninstall");
            k.SetValue("QuietUninstallString",Quote(CachedSetup)+" --uninstall --quiet");
            k.SetValue("NoModify",1,RegistryValueKind.DWord);
            k.SetValue("NoRepair",1,RegistryValueKind.DWord);
        }
        // Preserve the existing opt-in; do not enable desktop autostart for new users.
        using(var k=Registry.CurrentUser.OpenSubKey(Run,true)) {
            string v=k==null ? null : k.GetValue("DECA Desktop") as string;
            if(v!=null && String.Equals(Path.GetFileName(v.Trim('"')),"deca.exe",StringComparison.OrdinalIgnoreCase))
                k.SetValue("DECA Desktop",Quote(App));
        }
    }
    static void Uninstall() {
        // Only package files; never remove the user profile or stop the daemon.
        using(var k=Registry.CurrentUser.OpenSubKey(Key))
            if(k==null || !String.Equals(k.GetValue("InstallLocation") as string,Home,StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("The per-user DECA package is not registered.");
        File.Delete(App); File.Delete(Link);
        using(var k=Registry.CurrentUser.OpenSubKey(Run,true))
            if(k!=null && String.Equals(k.GetValue("DECA Desktop") as string,Quote(App),StringComparison.OrdinalIgnoreCase))
                k.DeleteValue("DECA Desktop",false);
        Registry.CurrentUser.DeleteSubKeyTree(Key,false);
        if(Directory.Exists(Home) && Directory.GetFileSystemEntries(Home).Length==0) Directory.Delete(Home);
    }
    [STAThread] static int Main(string[] args) {
        bool quiet=Array.IndexOf(args,"--quiet")>=0;
        try {
            args=Array.FindAll(args,a=>a!="--quiet");
            if(args.Length==1 && args[0]=="--verify") Verify();
            else if(args.Length==1 && args[0]=="--uninstall") Uninstall();
            else if(args.Length==2 && args[0]=="--component") Component(args[1]);
            else if(args.Length==0) {
                Verify();
                Install();
                if(!quiet) Launch();
            } else throw new ArgumentException("Unknown DECA Setup option.");
            return 0;
        } catch(Exception e) {
            if(Array.IndexOf(args,"--verify")<0) {
                try { Directory.CreateDirectory(Cache); File.WriteAllText(Path.Combine(Cache,"setup-error.log"),e.ToString()); } catch {}
                if(!quiet) MessageBox.Show(e.Message,"DECA Setup",MessageBoxButtons.OK,MessageBoxIcon.Error);
            }
            return 1;
        }
    }
}
