using System;
using System.IO;
using System.IO.Compression;
using System.Security.Cryptography;
using System.Threading;
using System.Net.Sockets;
using System.Diagnostics;
using System.Windows.Forms;
using System.Text;
using System.Reflection;
using System.Drawing;
[assembly: AssemblyTitle("OEMK")]
[assembly: AssemblyProduct("OEMK")]
[assembly: AssemblyVersion("1.7.0.0")]
class App {
 const int Port=47639;
 const string Url="http://127.0.0.1:47639/";
 const string NodeUrl="https://nodejs.org/dist/v22.14.0/node-v22.14.0-win-x64.zip";
 const string ModeladoUrl="https://github.com/alegauss/modelado/releases/download/v0.3.0/Modelado-Setup-0.3.0.exe";
 const string ModeladoSha="075924C84A7CBCC7EC45F5D9543754765684D94A8658532F8926BEBF735342BC";

 static volatile bool cancelRequested=false;
 static volatile bool skipEngineRequested=false;
 static Process activeSetupProc=null;

 static void KillActiveSetup(){
  var p=activeSetupProc;
  activeSetupProc=null;
  if(p==null)return;
  try{if(!p.HasExited)p.Kill();}catch{}
 }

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
   Path.Combine(root,@"engines\nodejs\node.exe"),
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

 static string Sha256File(string path){
  using(var sha=SHA256.Create())
  using(var fs=File.OpenRead(path)){
   byte[] h=sha.ComputeHash(fs);
   var sb=new StringBuilder(64);
   foreach(byte b in h)sb.Append(b.ToString("X2"));
   return sb.ToString();
  }
 }

 static long DirSizeBytes(string dir){
  long sum=0;
  try{
   if(!Directory.Exists(dir))return 0;
   foreach(string f in Directory.GetFiles(dir,"*",SearchOption.AllDirectories)){
    try{sum+=new FileInfo(f).Length;}catch{}
   }
  }catch{}
  return sum;
 }

 static int RunCommandCapture(string exe,string args,string cwd,string prependPath,out string output,Action onTick){
  var sb=new StringBuilder();
  var psi=new ProcessStartInfo(exe,args){
   WorkingDirectory=cwd,UseShellExecute=false,CreateNoWindow=true,
   RedirectStandardError=true,RedirectStandardOutput=true
  };
  if(!string.IsNullOrEmpty(prependPath)){
   psi.EnvironmentVariables["PATH"]=prependPath+";"+(Environment.GetEnvironmentVariable("PATH")??"");
  }
  using(var p=Process.Start(psi)){
   activeSetupProc=p;
   p.ErrorDataReceived+=(s,e)=>{if(e.Data!=null)lock(sb){if(sb.Length<4000)sb.AppendLine(e.Data);}};
   p.OutputDataReceived+=(s,e)=>{if(e.Data!=null)lock(sb){if(sb.Length<4000)sb.AppendLine(e.Data);}};
   p.BeginErrorReadLine();
   p.BeginOutputReadLine();
   while(!p.WaitForExit(350)){
    if(cancelRequested||skipEngineRequested){
     try{p.Kill();}catch{}
     break;
    }
    if(onTick!=null)try{onTick();}catch{}
   }
   if(activeSetupProc==p)activeSetupProc=null;
   lock(sb){output=sb.ToString().Trim();}
   return p.HasExited?p.ExitCode:-1;
  }
 }

 static bool DownloadFile(string url,string dst,string expectedSha,Action<long> onBytes,out string err){
  err=null;
  string part=dst+".part";
  try{if(File.Exists(part))File.Delete(part);}catch{}
  string dummy;
  int code=RunCommandCapture(
   "curl.exe",
   "-fSL --retry 3 --retry-delay 2 -o \""+part+"\" \""+url+"\"",
   Path.GetDirectoryName(dst),
   null,
   out dummy,
   ()=>{
    if(onBytes!=null&&File.Exists(part)){
     try{onBytes(new FileInfo(part).Length);}catch{}
    }
   });
  if(cancelRequested||skipEngineRequested){
   try{if(File.Exists(part))File.Delete(part);}catch{}
   return false;
  }
  if(code!=0||!File.Exists(part)){
   err="İndirme başarısız (kod "+code+"): "+dummy;
   return false;
  }
  if(!string.IsNullOrEmpty(expectedSha)){
   string actual=Sha256File(part);
   if(!string.Equals(actual,expectedSha,StringComparison.OrdinalIgnoreCase)){
    try{File.Delete(part);}catch{}
    err="SHA-256 doğrulaması uyuşmadı.";
    return false;
   }
  }
  try{if(File.Exists(dst))File.Delete(dst);}catch{}
  File.Move(part,dst);
  return true;
 }

 static string EnsurePortableNode(string root,Action<string> setStatus,out string err){
  err=null;
  string nodeDir=Path.Combine(root,@"engines\nodejs");
  string nodeExe=Path.Combine(nodeDir,"node.exe");
  if(File.Exists(nodeExe))return nodeExe;
  Directory.CreateDirectory(Path.Combine(root,"engines"));
  string zipPath=Path.Combine(root,@"engines\node-portable.zip");
  setStatus("[1/4] Node.js otomatik indiriliyor (~33 MB)…");
  if(!DownloadFile(NodeUrl,zipPath,null,b=>{
   setStatus("[1/4] Node.js indiriliyor · "+(b/1048576.0).ToString("0.0")+" / 33 MB…");
  },out err))return null;
  setStatus("[1/4] Node.js çıkarılıyor…");
  string tmpDir=Path.Combine(root,@"engines\_node_tmp");
  try{if(Directory.Exists(tmpDir))Directory.Delete(tmpDir,true);}catch{}
  ZipFile.ExtractToDirectory(zipPath,tmpDir);
  try{File.Delete(zipPath);}catch{}
  string[] subs=Directory.GetDirectories(tmpDir);
  string srcDir=subs.Length==1?subs[0]:tmpDir;
  try{if(Directory.Exists(nodeDir))Directory.Delete(nodeDir,true);}catch{}
  Directory.Move(srcDir,nodeDir);
  try{if(Directory.Exists(tmpDir))Directory.Delete(tmpDir,true);}catch{}
  return File.Exists(nodeExe)?nodeExe:null;
 }

 static string DiagnoseServerCrash(string node,string root){
  try{
   string outTxt;
   RunCommandCapture(node,"server.mjs",root,Path.GetDirectoryName(node),out outTxt,null);
   return outTxt;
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

 static string RunStartupWork(string root,bool testMode,Action<string> setStatus,Action<bool> showSkipBtn){
  if(!File.Exists(Path.Combine(root,"server.mjs")))
   return "OEMK.exe ile Studio klasörünü aynı dizinde tut.";

  setStatus("Yerel sunucu kontrol ediliyor…");
  if(Up())return null;

  Directory.CreateDirectory(Path.Combine(root,"engines"));
  Directory.CreateDirectory(Path.Combine(root,"assets"));

  // [1/4] Node.js (uses installed Node.js or downloads portable Node.js automatically!)
  string node=FindNode(root);
  if(node==null){
   string nErr;
   node=EnsurePortableNode(root,setStatus,out nErr);
   if(cancelRequested)return null;
   if(node==null)return "Node.js otomatik kurulamadı.\n"+(nErr??"İnternet bağlantını kontrol et veya nodejs.org üzerinden kur.");
  }
  string nodeDir=Path.GetDirectoryName(node);

  // [2/4] Node.js packages (Studio/node_modules)
  string coreCheck=Path.Combine(root,@"node_modules\@gltf-transform\core\package.json");
  if(!File.Exists(coreCheck)){
   string npm=FindNpm(node);
   if(npm==null)return "npm.cmd bulunamadı. İnternet bağlantını kontrol edip tekrar dene.";
   setStatus("[2/4] Uygulama paketleri kuruluyor (~15 sn)…");
   string outTxt;
   int ec=RunCommandCapture("cmd.exe","/c \"\""+npm+"\" ci --ignore-scripts --no-fund --no-audit\"",root,nodeDir,out outTxt,null);
   if(cancelRequested)return null;
   if(ec!=0||!File.Exists(coreCheck)){
    try{File.WriteAllText(Path.Combine(root,"server-error.log"),"NPM INSTALL FAILED (code "+ec+"):\r\n"+outTxt,Encoding.UTF8);}catch{}
    return "İlk açılış paket kurulumu başarısız (internet bağlantısını kontrol et).\nAyrıntı: Studio\\server-error.log";
   }
  }

  // [3/4] Fast 3D AI engine (Modelado + TripoSR) — auto-install ONCE if NO 3D engine exists yet
  bool hasGpu=File.Exists(Path.Combine(root,@"engines\trellis\trellis-cli.exe"))&&File.Exists(Path.Combine(root,@"engines\trellis-models\tex_dec.gguf"));
  string modExe=Path.Combine(root,@"engines\modelado\modelado-cli.exe");
  string tripoFlag=Path.Combine(root,@"engines\tripo\triposr-encoder\fp32.onnx");
  bool hasCpu=File.Exists(modExe)&&File.Exists(tripoFlag);

  if(!testMode&&!hasGpu&&!hasCpu&&!skipEngineRequested){
   showSkipBtn(true);
   if(!File.Exists(modExe)){
    string setupExe=Path.Combine(root,@"engines\ModeladoSetup.exe");
    string dlErr;
    if(!File.Exists(setupExe)){
     setStatus("[3/4] Hızlı 3D motoru indiriliyor (Modelado)…");
     DownloadFile(ModeladoUrl,setupExe,ModeladoSha,b=>{
      setStatus("[3/4] Hızlı 3D motoru indiriliyor · "+(b/1048576.0).ToString("0.0")+" MB…");
     },out dlErr);
    }
    if(!cancelRequested&&!skipEngineRequested&&File.Exists(setupExe)){
     setStatus("[3/4] Hızlı 3D motoru sessizce kuruluyor…");
     string modDir=Path.Combine(root,@"engines\modelado");
     string outTxt;
     RunCommandCapture(setupExe,"/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /SP- /CURRENTUSER /DIR=\""+modDir+"\"",root,null,out outTxt,null);
    }
   }
   if(!cancelRequested&&!skipEngineRequested&&File.Exists(modExe)&&!File.Exists(tripoFlag)){
    string tripoDir=Path.Combine(root,@"engines\tripo");
    Directory.CreateDirectory(tripoDir);
    setStatus("[3/4] TripoSR 3D ağırlıkları indiriliyor (ilk açılışta tek sefer)…");
    string outTxt;
    RunCommandCapture(modExe,"download object --provider cpu --models \""+tripoDir+"\"",root,null,out outTxt,()=>{
     long mb=DirSizeBytes(tripoDir)/1048576L;
     if(mb>0)setStatus("[3/4] TripoSR 3D motoru indiriliyor · "+mb+" MB / ~1765 MB…");
    });
   }
   showSkipBtn(false);
   if(cancelRequested)return null;
  }

  // [4/4] Start local server cleanly (no redirected pipes -> zero EPIPE risk)
  setStatus("[4/4] Yerel sunucu başlatılıyor…");
  var start=new ProcessStartInfo(node,"server.mjs"){
   WorkingDirectory=root,UseShellExecute=false,CreateNoWindow=true
  };
  start.EnvironmentVariables["PATH"]=nodeDir+";"+(Environment.GetEnvironmentVariable("PATH")??"");
  Process proc=Process.Start(start);
  int i=0;
  while(!Up()&&!proc.HasExited&&!cancelRequested&&i++<90){
   Thread.Sleep(220);
  }
  if(cancelRequested)return null;
  if(!Up()){
   string detail=DiagnoseServerCrash(node,root);
   try{
    File.WriteAllText(Path.Combine(root,"server-error.log"),
     "NODE: "+node+"\r\nEXIT: "+(proc.HasExited?proc.ExitCode.ToString():"RUNNING")+"\r\n"+detail,Encoding.UTF8);
   }catch{}
   string shortErr=detail.Length>320?detail.Substring(0,320)+"…":detail;
   return "Yerel sunucu açılamadı.\n\n"+
    (shortErr.Length>0?"Hata detayı:\n"+shortErr+"\n\n":"")+
    "Kontrol et:\n1. İnternet bağlantısını kontrol et.\n2. 47639 portu başka programda açık olmamalı.\n\nTam kayıt: Studio\\server-error.log";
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
   string err=RunStartupWork(root,true,s=>{},b=>{});
   if(err!=null)Environment.Exit(1);
   return;
  }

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
   Size=new Size(600,362),
   TopMost=true,
   BackColor=bg,
   ShowInTaskbar=true,
   Text="OEMK"
  };
  try{splash.Icon=Icon.ExtractAssociatedIcon(Application.ExecutablePath);}catch{}
  int animPhase=0;
  splash.Paint+=(s,e)=>{
   using(var pen=new Pen(border,2))e.Graphics.DrawRectangle(pen,1,1,splash.Width-3,splash.Height-3);
   int bx=110,by=312,bw=380,bh=5;
   using(var bBg=new SolidBrush(barBg))e.Graphics.FillRectangle(bBg,bx,by,bw,bh);
   int segW=115;
   int pos=(animPhase%(bw+segW))-segW;
   int x0=Math.Max(bx,bx+pos);
   int x1=Math.Min(bx+bw,bx+pos+segW);
   if(x1>x0)using(var bFg=new SolidBrush(barFg))e.Graphics.FillRectangle(bFg,x0,by,x1-x0,bh);
  };
  try{
   string logoPath=Path.Combine(root,"web","OEMK.png");
   if(File.Exists(logoPath)){
    var ms=new MemoryStream(File.ReadAllBytes(logoPath));
    splash.Controls.Add(new PictureBox{Image=Image.FromStream(ms),SizeMode=PictureBoxSizeMode.Zoom,Bounds=new Rectangle(251,22,98,98),BackColor=Color.Transparent});
   }
  }catch{}
  var closeBtn=new Button{Text="✕",FlatStyle=FlatStyle.Flat,ForeColor=muted,BackColor=bg,Bounds=new Rectangle(560,10,28,26),Cursor=Cursors.Hand};
  closeBtn.FlatAppearance.BorderSize=0;
  closeBtn.Click+=(s,e)=>{cancelRequested=true;KillActiveSetup();splash.Close();};
  splash.Controls.Add(closeBtn);

  splash.Controls.Add(new Label{Text="OEMK",Font=new Font("Segoe UI",38,FontStyle.Bold),ForeColor=fg,TextAlign=ContentAlignment.MiddleCenter,Bounds=new Rectangle(0,122,600,70),BackColor=Color.Transparent});
  splash.Controls.Add(new Label{Text="Yerel 3D Atölye  ·  Tamamen Açık Kaynak",Font=new Font("Segoe UI",12,FontStyle.Bold),ForeColor=sub,TextAlign=ContentAlignment.MiddleCenter,Bounds=new Rectangle(0,194,600,30),BackColor=Color.Transparent});
  splash.Controls.Add(new Label{Text="Bugün neyi 3D’ye dönüştürelim?",Font=new Font("Segoe UI",11),ForeColor=sub,TextAlign=ContentAlignment.MiddleCenter,Bounds=new Rectangle(0,226,600,26),BackColor=Color.Transparent});
  var statusLbl=new Label{Text="Hazırlanıyor…",Font=new Font("Segoe UI",9.5f),ForeColor=muted,TextAlign=ContentAlignment.MiddleCenter,Bounds=new Rectangle(20,268,560,28),BackColor=Color.Transparent};
  splash.Controls.Add(statusLbl);

  var skipBtn=new Button{Text="Motor indirmeyi atla (şimdi aç)",FlatStyle=FlatStyle.Flat,ForeColor=muted,BackColor=bg,Font=new Font("Segoe UI",8.5f),Bounds=new Rectangle(190,326,220,26),Cursor=Cursors.Hand,Visible=false};
  skipBtn.FlatAppearance.BorderSize=0;
  skipBtn.Click+=(s,e)=>{skipEngineRequested=true;KillActiveSetup();skipBtn.Visible=false;statusLbl.Text="Atlandı · Sunucu başlatılıyor…";};
  splash.Controls.Add(skipBtn);

  var animTimer=new System.Windows.Forms.Timer{Interval=25};
  animTimer.Tick+=(s,e)=>{animPhase+=7;splash.Invalidate(new Rectangle(108,310,384,9));};
  animTimer.Start();

  string finalErr=null;
  var started=DateTime.UtcNow;

  splash.Shown+=(s,e)=>{
   var worker=new Thread(()=>{
    try{
     finalErr=RunStartupWork(root,false,msg=>{
      try{if(!splash.IsDisposed&&splash.IsHandleCreated)splash.BeginInvoke((Action)(()=>statusLbl.Text=msg));}catch{}
     },show=>{
      try{if(!splash.IsDisposed&&splash.IsHandleCreated)splash.BeginInvoke((Action)(()=>skipBtn.Visible=show));}catch{}
     });
     if(finalErr==null&&!cancelRequested){
      double rem=1.2-(DateTime.UtcNow-started).TotalSeconds;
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

  if(cancelRequested)return;
  if(finalErr!=null){
   MessageBox.Show(finalErr,"OEMK",MessageBoxButtons.OK,MessageBoxIcon.Warning);
   return;
  }
  OpenBrowser();
 }
}
