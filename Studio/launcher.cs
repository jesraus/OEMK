using System;
using System.IO;
using System.Threading;
using System.Net;
using System.Diagnostics;
using System.Windows.Forms;
using System.Text;
using System.Reflection;
using System.Drawing;
[assembly: AssemblyTitle("OEMK")]
[assembly: AssemblyProduct("OEMK")]
[assembly: AssemblyVersion("1.5.1.0")]
class App {
 const string url="http://127.0.0.1:47639/";
 static bool Up(){
  try {
   var r=(HttpWebRequest)WebRequest.Create(url+"health");
   r.Proxy=null;
   r.Timeout=700;
   using(var resp=r.GetResponse())
   using(var f=new StreamReader(resp.GetResponseStream()))
    return f.ReadToEnd()=="OEMK-v1";
  }catch{return false;}
 }
 static string FindNode(string root){
  string[] candidates=new string[]{
   Path.Combine(root,@"engines\node.exe"),
   Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),@"nodejs\node.exe"),
   Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86),@"nodejs\node.exe"),
   Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),@"Programs\nodejs\node.exe")
  };
  foreach(string c in candidates){if(!string.IsNullOrEmpty(c)&&File.Exists(c))return c;}
  string pathEnv=Environment.GetEnvironmentVariable("PATH")??"";
  foreach(string dir in pathEnv.Split(';')){
   try{
    string d=dir.Trim().Trim('"');
    if(d.Length==0)continue;
    string p=Path.Combine(d,"node.exe");
    if(File.Exists(p))return p;
   }catch{}
  }
  return null;
 }
 static string FindNpm(string nodeExe){
  string nodeDir=Path.GetDirectoryName(nodeExe);
  string[] candidates=new string[]{
   Path.Combine(nodeDir,"npm.cmd"),
   Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),@"nodejs\npm.cmd"),
   Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86),@"nodejs\npm.cmd"),
   Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),@"Programs\nodejs\npm.cmd")
  };
  foreach(string c in candidates){if(!string.IsNullOrEmpty(c)&&File.Exists(c))return c;}
  string pathEnv=Environment.GetEnvironmentVariable("PATH")??"";
  foreach(string dir in pathEnv.Split(';')){
   try{
    string d=dir.Trim().Trim('"');
    if(d.Length==0)continue;
    string p=Path.Combine(d,"npm.cmd");
    if(File.Exists(p))return p;
   }catch{}
  }
  return null;
 }
 [STAThread]static void Main(string[] args) {
  Application.EnableVisualStyles();
  if(args.Length>0&&args[0]=="--folder"){
   using(var dlg=new FolderBrowserDialog()){
    dlg.Description="Three.js oyun projesinin ana klasörünü seç";
    dlg.ShowNewFolderButton=false;
    dlg.RootFolder=Environment.SpecialFolder.Desktop;
    if(dlg.ShowDialog()==DialogResult.OK){
     using(var output=new StreamWriter(Console.OpenStandardOutput(),new UTF8Encoding(false)))
      output.Write(dlg.SelectedPath);
    }
   }
   return;
  }
  Form splash=null;
  Label statusLbl=null;
  Action<string> setStatus=(msg)=>{
   if(statusLbl!=null&&splash!=null&&!splash.IsDisposed){
    statusLbl.Text=msg;
    Application.DoEvents();
   }
  };
  try{
   string root=Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"Studio");
   var started=DateTime.UtcNow;
   if(args.Length==0){
    string theme=Path.Combine(root,"theme.txt");
    bool dark=File.Exists(theme)&&File.ReadAllText(theme).Trim()=="dark";
    Color bg=dark?Color.FromArgb(8,13,17):Color.FromArgb(228,252,246);
    Color fg=dark?Color.FromArgb(120,242,212):Color.FromArgb(7,68,74);
    Color sub=dark?Color.FromArgb(215,244,238):Color.FromArgb(16,94,98);
    Color muted=dark?Color.FromArgb(136,174,184):Color.FromArgb(62,112,126);
    Color border=dark?Color.FromArgb(34,76,78):Color.FromArgb(148,218,205);
    splash=new Form{FormBorderStyle=FormBorderStyle.None,StartPosition=FormStartPosition.CenterScreen,Size=new Size(600,340),TopMost=true,BackColor=bg};
    splash.Icon=Icon.ExtractAssociatedIcon(Application.ExecutablePath);
    splash.Paint+=(s,e)=>{using(var pen=new Pen(border,2))e.Graphics.DrawRectangle(pen,1,1,splash.Width-3,splash.Height-3);};
    string logoPath=Path.Combine(root,"web","OEMK.png");
    if(File.Exists(logoPath)){
     splash.Controls.Add(new PictureBox{Image=Image.FromFile(logoPath),SizeMode=PictureBoxSizeMode.Zoom,Bounds=new Rectangle(251,26,98,98),BackColor=Color.Transparent});
    }
    splash.Controls.Add(new Label{Text="OEMK",Font=new Font("Segoe UI",38,FontStyle.Bold),ForeColor=fg,TextAlign=ContentAlignment.MiddleCenter,Bounds=new Rectangle(0,126,600,72),BackColor=Color.Transparent});
    splash.Controls.Add(new Label{Text="Yerel 3D Atölye  ·  Tamamen Açık Kaynak",Font=new Font("Segoe UI",12,FontStyle.Bold),ForeColor=sub,TextAlign=ContentAlignment.MiddleCenter,Bounds=new Rectangle(0,202,600,32),BackColor=Color.Transparent});
    splash.Controls.Add(new Label{Text="Bugün neyi 3D’ye dönüştürelim?",Font=new Font("Segoe UI",11),ForeColor=sub,TextAlign=ContentAlignment.MiddleCenter,Bounds=new Rectangle(0,236,600,28),BackColor=Color.Transparent});
    statusLbl=new Label{Text="Donanım taranıyor  ·  Motorlar hazırlanıyor",Font=new Font("Segoe UI",9.5f),ForeColor=muted,TextAlign=ContentAlignment.MiddleCenter,Bounds=new Rectangle(0,282,600,26),BackColor=Color.Transparent};
    splash.Controls.Add(statusLbl);
    splash.Show();Application.DoEvents();
   }
   if(!File.Exists(Path.Combine(root,"server.mjs")))
    throw new Exception("OEMK.exe ile Studio klasörünü aynı dizinde tut.");
   if(!Up()){
    string node=FindNode(root);
    if(node==null){
     if(splash!=null){splash.Close();splash=null;}
     var ans=MessageBox.Show(
      "Bilgisayarında Node.js bulunamadı.\n\nOEMK yerel sunucusunun çalışması için Node.js 20+ (LTS) kurulu olmalıdır.\n\nNode.js indirme sayfasını şimdi açmak ister misin?",
      "OEMK · Node.js Gerekli",MessageBoxButtons.YesNo,MessageBoxIcon.Information);
     if(ans==DialogResult.Yes)Process.Start("https://nodejs.org/");
     return;
    }
    // Auto-install Studio/node_modules on first launch if missing (e.g. extracted ZIP without running Kurulum.bat)
    string nm=Path.Combine(root,"node_modules");
    string coreCheck=Path.Combine(nm,@"@gltf-transform\core\package.json");
    if(!File.Exists(coreCheck)){
     string npm=FindNpm(node);
     if(npm==null)
      throw new Exception("Studio\\node_modules eksik ve npm.cmd bulunamadı.\n\nLütfen Kurulum.bat dosyasını çalıştır veya Node.js 20+ LTS kur.");
     setStatus("İlk açılış · Node.js paketleri otomatik kuruluyor (15–30 sn)…");
     var installPsi=new ProcessStartInfo("cmd.exe","/c \"\""+npm+"\" ci --ignore-scripts --no-fund --no-audit\""){
      WorkingDirectory=root,UseShellExecute=false,CreateNoWindow=true,
      RedirectStandardError=true,RedirectStandardOutput=true
     };
     var ip=Process.Start(installPsi);
     string iOut=ip.StandardOutput.ReadToEnd();
     string iErr=ip.StandardError.ReadToEnd();
     ip.WaitForExit();
     if(ip.ExitCode!=0||!File.Exists(coreCheck)){
      try{File.WriteAllText(Path.Combine(root,"server-error.log"),"NPM INSTALL FAILED (code "+ip.ExitCode+"):\r\n"+iErr+"\r\n"+iOut,Encoding.UTF8);}catch{}
      throw new Exception("İlk açılış paket kurulumu tamamlanamadı (internet bağlantısı veya Node.js 20+ gerekli).\n\nÖnce Kurulum.bat dosyasını çalıştır.\nAyrıntı: Studio\\server-error.log");
     }
     setStatus("Paketler kuruldu · Yerel sunucu başlatılıyor…");
    }
    var errBuf=new StringBuilder();
    var start=new ProcessStartInfo(node,"server.mjs"){
     WorkingDirectory=root,UseShellExecute=false,CreateNoWindow=true,
     RedirectStandardError=true,RedirectStandardOutput=true
    };
    var proc=Process.Start(start);
    proc.ErrorDataReceived+=(s,e)=>{if(e.Data!=null)lock(errBuf){if(errBuf.Length<2000)errBuf.AppendLine(e.Data);}};
    proc.OutputDataReceived+=(s,e)=>{if(e.Data!=null)lock(errBuf){if(errBuf.Length<2000)errBuf.AppendLine(e.Data);}};
    proc.BeginErrorReadLine();
    proc.BeginOutputReadLine();
    int i=0;
    while(!Up()&&!proc.HasExited&&i++<90){
     Application.DoEvents();
     Thread.Sleep(220);
    }
    if(!Up()){
     string detail="";
     lock(errBuf){detail=errBuf.ToString().Trim();}
     try{File.WriteAllText(Path.Combine(root,"server-error.log"),"NODE: "+node+"\r\nEXIT: "+(proc.HasExited?proc.ExitCode.ToString():"RUNNING")+"\r\n"+detail,Encoding.UTF8);}catch{}
     string shortErr=detail.Length>320?detail.Substring(0,320)+"…":detail;
     throw new Exception(
      "Yerel sunucu açılamadı.\n\n"+
      (shortErr.Length>0?"Hata detayı:\n"+shortErr+"\n\n":"")+
      "Kontrol et:\n1. Kurulum.bat dosyasını çalıştırdığından emin ol.\n2. Node.js 20+ (LTS) kurulu olmalı.\n3. 47639 bağlantı noktası başka programda açık olmamalı.\n\nTam kayıt: Studio\\server-error.log");
    }
   }
   if(args.Length>0&&args[0]=="--test")return;
   while((DateTime.UtcNow-started).TotalSeconds<1.8){Application.DoEvents();Thread.Sleep(45);}
   if(splash!=null){splash.Close();splash=null;}
   string edge=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86),@"Microsoft\Edge\Application\msedge.exe");
   if(!File.Exists(edge))edge=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),@"Microsoft\Edge\Application\msedge.exe");
   if(File.Exists(edge))Process.Start(edge,"--app="+url+" --window-size=1440,930");else Process.Start(url);
  }catch(Exception ex){
   if(splash!=null){try{splash.Close();}catch{}}
   MessageBox.Show(ex.Message,"OEMK",MessageBoxButtons.OK,MessageBoxIcon.Warning);
  }
 }
}
