using System;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using Microsoft.Win32;

internal static class Setup {
    const string Key = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\DECA";
    const string Run = @"Software\Microsoft\Windows\CurrentVersion\Run";
    static readonly string Local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
    static readonly string Home = Path.Combine(Local,"Programs","DECA");
    static readonly string App = Path.Combine(Home,"DECA.exe");
    static readonly string Daemon = Path.Combine(Home,"deca-daemon.exe");
    static readonly string Cache = Path.Combine(Local,"DECA","Installer");
    static readonly string CachedSetup = Path.Combine(Cache,"DECA-Setup.exe");
    static readonly string Link = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs),"DECA.lnk");
    static string Quote(string s) { return "\"" + s + "\""; }
    static void Put(Stream input,string target) {
        string tmp=target+"."+Guid.NewGuid().ToString("N")+".tmp";
        try {
            using(var output = new FileStream(tmp,FileMode.CreateNew,FileAccess.Write,FileShare.None)) {
                input.CopyTo(output); output.Flush(true);
            }
            if(File.Exists(target)) File.Replace(tmp,target,null); else File.Move(tmp,target);
        } finally { if(File.Exists(tmp)) File.Delete(tmp); }
    }
    static Stream Payload(string name) {
        var stream=Assembly.GetExecutingAssembly().GetManifestResourceStream(name);
        if(stream==null || stream.Length<65536 || stream.ReadByte()!=77 || stream.ReadByte()!=90)
            throw new InvalidDataException("Invalid package resource: "+name);
        stream.Position=0; return stream;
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
    static void Install() {
        string self=Assembly.GetExecutingAssembly().Location;
        Directory.CreateDirectory(Home); Directory.CreateDirectory(Cache);
        using(var desktop=Payload("deca.desktop"))
        using(var daemon=Payload("deca.daemon")) {
            if(!File.Exists(Daemon)) Put(daemon,Daemon);
            Put(desktop,App);
        }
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
        File.Delete(Daemon); File.Delete(App); File.Delete(Link);
        using(var k=Registry.CurrentUser.OpenSubKey(Run,true))
            if(k!=null && String.Equals(k.GetValue("DECA Desktop") as string,Quote(App),StringComparison.OrdinalIgnoreCase))
                k.DeleteValue("DECA Desktop",false);
        Registry.CurrentUser.DeleteSubKeyTree(Key,false);
        if(Directory.Exists(Home) && Directory.GetFileSystemEntries(Home).Length==0) Directory.Delete(Home);
    }
    [STAThread] static int Main(string[] args) {
        try {
            if(Array.IndexOf(args,"--verify")>=0) {
                using(var desktop=Payload("deca.desktop"))
                using(var daemon=Payload("deca.daemon")) {}
            } else if(Array.IndexOf(args,"--uninstall")>=0) Uninstall();
            else Install();
            return 0;
        } catch(Exception e) {
            try { Directory.CreateDirectory(Cache); File.WriteAllText(Path.Combine(Cache,"setup-error.log"),e.ToString()); } catch {}
            return 1;
        }
    }
}
