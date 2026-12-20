using System;
using System.IO;
using System.Threading;
using System.Net.Sockets;
using System.Diagnostics;
using System.Windows.Forms;
using System.Text;
using System.Reflection;
using System.Drawing;
[assembly: AssemblyTitle("OEMK")]
[assembly: AssemblyProduct("OEMK")]
[assembly: AssemblyVersion("1.5.2.0")]
class App {
 const int Port=47639;
 const string Url="http://127.0.0.1:47639/";

 // Fast raw TCP health check (<2 ms, bypasses .NET HttpWebRequest / Windows WPAD proxy stalls)
 static bool Up(){
  try{
   using(var cli=new TcpClient()){
    var ar=cli.BeginConnect("127.0.0.1",Port,null,null);
    if(!ar.AsyncWaitHandle.WaitOne(400,false))return false;
    cli.EndConnect(ar);
    cli.ReceiveTimeout=500;
    cli.SendTimeout=500;
    using(var ns=cli.GetStream()){
     byte[] req=Encoding.ASCII.GetBytes("GET /health HTTP/1.1\r\nHost: 127.0.0.1:47639\r\nConnection: close\r\n\r\n");
     ns.Write(req,0,req.Length);
     byte[] buf=new byte[512];
     int n=ns.Read(buf,0,buf.Length);
     if(n<=0)return false;
     string resp=Encoding.ASCII.GetString(buf,0,n);
     return resp.Contains("OEMK-v1");
    }
   }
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

 // Captures exact startup stderr cleanly if daemon failed (avoids redirecting pipes on live daemon)
 static string DiagnoseServerCrash(string node,string root){
  try{
   var sb=new StringBuilder();
   var psi=new ProcessStartInfo(node,"server.mjs"){
    WorkingDirectory=root,UseShellExecute=false,CreateNoWindow=true,
    RedirectStandardError=true,RedirectStandardOutput=true
   };
   using(var p=Process.Start(psi)){
    p.ErrorDataReceived+=(s,e)=>{if(e.Data!=null)lock(sb){if(sb.Length<2000)sb.AppendLine(e.Data);}};
    p.OutputDataReceived+=(s,e)=>{if(e.Data!=null)lock(sb){if(sb.Length<2000)sb.AppendLine(e.Data);}};
    p.BeginErrorReadLine();
    p.BeginOutputReadLine();
    if(!p.WaitForExit(3500)){try{p.Kill();}catch{}}
   }
   lock(sb){return sb.ToString().Trim();}
  }catch(Exception ex){return ex.Message;}
 }

 static void OpenBrowser(){
  try{
   string edge=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86),@"Microsoft\Edge\Application\msedge.exe");
   if(!File.Exists(edge))edge=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),@"Microsoft\Edge\Application\msedge.exe");
   if(File.Exists(edge))Process.Start(edge,"--app="+Url+" --window-size=1440,930");
   else Process.Start(Url);
  }catch{
   try{Process.Start(Url);}catch{}
  }
 }

 static string RunStartupWork(string root,bool testMode,Action<string> setStatus,out bool missingNode){
  missingNode=false;
  if(!File.Exists(Path.Combine(root,"server.mjs")))
   return "OEMK.exe ile Studio klasörünü aynı dizinde tut.";

  setStatus("Yerel sunucu kontrol ediliyor…");
  if(Up())return null;

  string node=FindNode(root);
  if(node==null){
   missingNode=true;
   return null;
  }

  // Auto-install Studio/node_modules on first launch if missing
  string coreCheck=Path.Combine(root,@"node_modules\@gltf-transform\core\package.json");
  if(!File.Exists(coreCheck)){
   string npm=FindNpm(node);
   if(npm==null)
    return "Studio\\node_modules eksik ve npm.cmd bulunamadı.\n\nÖnce Kurulum.bat dosyasını çalıştır veya Node.js 20+ LTS kur.";
   setStatus("İlk açılış · Paketler otomatik kuruluyor (15–30 sn)…");
   var outSb=new StringBuilder();
   var installPsi=new ProcessStartInfo("cmd.exe","/c \"\""+npm+"\" ci --ignore-scripts --no-fund --no-audit\""){
    WorkingDirectory=root,UseShellExecute=false,CreateNoWindow=true,
    RedirectStandardError=true,RedirectStandardOutput=true
   };
   using(var ip=Process.Start(installPsi)){
    ip.ErrorDataReceived+=(s,e)=>{if(e.Data!=null)lock(outSb){if(outSb.Length<4000)outSb.AppendLine(e.Data);}};
    ip.OutputDataReceived+=(s,e)=>{if(e.Data!=null)lock(outSb){if(outSb.Length<4000)outSb.AppendLine(e.Data);}};
    ip.BeginErrorReadLine();
    ip.BeginOutputReadLine();
    ip.WaitForExit();
    if(ip.ExitCode!=0||!File.Exists(coreCheck)){
     string logTxt;lock(outSb){logTxt=outSb.ToString();}
     try{File.WriteAllText(Path.Combine(root,"server-error.log"),"NPM INSTALL FAILED (code "+ip.ExitCode+"):\r\n"+logTxt,Encoding.UTF8);}catch{}
     return "İlk açılış paket kurulumu tamamlanamadı (internet bağlantısı veya Node.js 20+ gerekli).\n\nÖnce Kurulum.bat dosyasını çalıştır.\nAyrıntı: Studio\\server-error.log";
    }
   }
  }

  setStatus("Yerel sunucu başlatılıyor…");
  // Launch daemon WITHOUT redirected pipes so node never hits EPIPE when OEMK.exe closes
  var start=new ProcessStartInfo(node,"server.mjs"){
   WorkingDirectory=root,UseShellExecute=false,CreateNoWindow=true
  };
  Process proc=Process.Start(start);
  int i=0;
  while(!Up()&&!proc.HasExited&&i++<90){
   Thread.Sleep(220);
  }
  if(!Up()){
   string detail=DiagnoseServerCrash(node,root);
   try{
    File.WriteAllText(Path.Combine(root,"server-error.log"),
     "NODE: "+node+"\r\nEXIT: "+(proc.HasExited?proc.ExitCode.ToString():"RUNNING")+"\r\n"+detail,Encoding.UTF8);
   }catch{}
   string shortErr=detail.Length>320?detail.Substring(0,320)+"…":detail;
   return "Yerel sunucu açılamadı.\n\n"+
    (shortErr.Length>0?"Hata detayı:\n"+shortErr+"\n\n":"")+
    "Kontrol et:\n1. Kurulum.bat dosyasını çalıştır.\n2. Node.js 20+ (LTS) kurulu olmalı.\n3. 47639 portu başka programda açık olmamalı.\n\nTam kayıt: Studio\\server-error.log";
  }
  return null;
 }

 [STAThread]static void Main(string[] args) {
  Application.EnableVisualStyles();
  Application.SetCompatibleTextRenderingDefault(false);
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

  string root=Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"Studio");
  bool testMode=args.Length>0&&args[0]=="--test";
  if(testMode){
   bool miss;
   string err=RunStartupWork(root,true,s=>{},out miss);
   if(miss||err!=null)Environment.Exit(1);
   return;
  }

  // Real WinForms message loop on UI thread; all I/O runs on a background thread -> NEVER "Not Responding"!
  string theme=Path.Combine(root,"theme.txt");
  bool dark=File.Exists(theme)&&File.ReadAllText(theme).Trim()=="dark";
  Color bg=dark?Color.FromArgb(8,13,17):Color.FromArgb(228,252,246);
  Color fg=dark?Color.FromArgb(120,242,212):Color.FromArgb(7,68,74);
  Color sub=dark?Color.FromArgb(215,244,238):Color.FromArgb(16,94,98);
  Color muted=dark?Color.FromArgb(136,174,184):Color.FromArgb(62,112,126);
  Color border=dark?Color.FromArgb(34,76,78):Color.FromArgb(148,218,205);
  Color barBg=dark?Color.FromArgb(24,42,50):Color.FromArgb(196,236,228);
  Color barFg=dark?Color.FromArgb(66,226,188):Color.FromArgb(4,126,109);

  var splash=new Form{
   FormBorderStyle=FormBorderStyle.None,
   StartPosition=FormStartPosition.CenterScreen,
   Size=new Size(600,348),
   TopMost=true,
   BackColor=bg,
   ShowInTaskbar=true,
   Text="OEMK"
  };
  try{splash.Icon=Icon.ExtractAssociatedIcon(Application.ExecutablePath);}catch{}
  int animPhase=0;
  splash.Paint+=(s,e)=>{
   using(var pen=new Pen(border,2))e.Graphics.DrawRectangle(pen,1,1,splash.Width-3,splash.Height-3);
   int bx=120,by=316,bw=360,bh=5;
   using(var bBg=new SolidBrush(barBg))e.Graphics.FillRectangle(bBg,bx,by,bw,bh);
   int segW=110;
   int pos=(animPhase%(bw+segW))-segW;
   int x0=Math.Max(bx,bx+pos);
   int x1=Math.Min(bx+bw,bx+pos+segW);
   if(x1>x0)using(var bFg=new SolidBrush(barFg))e.Graphics.FillRectangle(bFg,x0,by,x1-x0,bh);
  };
  try{
   string logoPath=Path.Combine(root,"web","OEMK.png");
   if(File.Exists(logoPath)){
    var ms=new MemoryStream(File.ReadAllBytes(logoPath));
    splash.Controls.Add(new PictureBox{Image=Image.FromStream(ms),SizeMode=PictureBoxSizeMode.Zoom,Bounds=new Rectangle(251,24,98,98),BackColor=Color.Transparent});
   }
  }catch{}
  splash.Controls.Add(new Label{Text="OEMK",Font=new Font("Segoe UI",38,FontStyle.Bold),ForeColor=fg,TextAlign=ContentAlignment.MiddleCenter,Bounds=new Rectangle(0,124,600,72),BackColor=Color.Transparent});
  splash.Controls.Add(new Label{Text="Yerel 3D Atölye  ·  Tamamen Açık Kaynak",Font=new Font("Segoe UI",12,FontStyle.Bold),ForeColor=sub,TextAlign=ContentAlignment.MiddleCenter,Bounds=new Rectangle(0,198,600,32),BackColor=Color.Transparent});
  splash.Controls.Add(new Label{Text="Bugün neyi 3D’ye dönüştürelim?",Font=new Font("Segoe UI",11),ForeColor=sub,TextAlign=ContentAlignment.MiddleCenter,Bounds=new Rectangle(0,232,600,28),BackColor=Color.Transparent});
  var statusLbl=new Label{Text="Hazırlanıyor…",Font=new Font("Segoe UI",9.5f),ForeColor=muted,TextAlign=ContentAlignment.MiddleCenter,Bounds=new Rectangle(20,274,560,26),BackColor=Color.Transparent};
  splash.Controls.Add(statusLbl);

  var animTimer=new System.Windows.Forms.Timer{Interval=25};
  animTimer.Tick+=(s,e)=>{animPhase+=7;splash.Invalidate(new Rectangle(118,314,364,9));};
  animTimer.Start();

  string finalErr=null;
  bool missingNode=false;
  var started=DateTime.UtcNow;

  splash.Shown+=(s,e)=>{
   var worker=new Thread(()=>{
    try{
     finalErr=RunStartupWork(root,false,msg=>{
      try{if(!splash.IsDisposed&&splash.IsHandleCreated)splash.BeginInvoke((Action)(()=>statusLbl.Text=msg));}catch{}
     },out missingNode);
     if(finalErr==null&&!missingNode){
      double rem=1.4-(DateTime.UtcNow-started).TotalSeconds;
      if(rem>0)Thread.Sleep((int)(rem*1000));
     }
    }catch(Exception ex){finalErr=ex.Message;}
    try{
     if(!splash.IsDisposed&&splash.IsHandleCreated)
      splash.BeginInvoke((Action)(()=>{animTimer.Stop();splash.Close();}));
    }catch{}
   });
   worker.IsBackground=true;
   worker.Start();
  };

  Application.Run(splash);
  animTimer.Dispose();

  if(missingNode){
   var ans=MessageBox.Show(
    "Bilgisayarında Node.js bulunamadı.\n\nOEMK yerel sunucusunun çalışması için Node.js 20+ (LTS) kurulu olmalıdır.\n\nNode.js indirme sayfasını şimdi açmak ister misin?",
    "OEMK · Node.js Gerekli",MessageBoxButtons.YesNo,MessageBoxIcon.Information);
   if(ans==DialogResult.Yes)try{Process.Start("https://nodejs.org/");}catch{}
   return;
  }
  if(finalErr!=null){
   MessageBox.Show(finalErr,"OEMK",MessageBoxButtons.OK,MessageBoxIcon.Warning);
   return;
  }
  OpenBrowser();
 }
}
