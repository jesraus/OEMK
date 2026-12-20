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
[assembly: AssemblyVersion("1.4.0.0")]
class App {
 const string url="http://127.0.0.1:47639/";
 static bool Up(){
  try {var r=(HttpWebRequest)WebRequest.Create(url+"health");r.Proxy=null;r.Timeout=700;using(var resp=r.GetResponse())using(var f=new StreamReader(resp.GetResponseStream()))return f.ReadToEnd()=="OEMK-v1";}catch{return false;}
 }
 [STAThread]static void Main(string[] args) {
  Application.EnableVisualStyles();
  if(args.Length>0&&args[0]=="--folder"){
   using(var dlg=new FolderBrowserDialog()){dlg.Description="Three.js oyun projesinin ana klasörünü seç";dlg.ShowNewFolderButton=false;dlg.RootFolder=Environment.SpecialFolder.Desktop;
   if(dlg.ShowDialog()==DialogResult.OK){using(var output=new StreamWriter(Console.OpenStandardOutput(),new UTF8Encoding(false))) output.Write(dlg.SelectedPath);} } return;
  }
  try{
   string root=Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"Studio");
   Form splash=null;var started=DateTime.UtcNow;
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
    splash.Controls.Add(new PictureBox{Image=Image.FromFile(Path.Combine(root,"web","OEMK.png")),SizeMode=PictureBoxSizeMode.Zoom,Bounds=new Rectangle(251,26,98,98),BackColor=Color.Transparent});
    splash.Controls.Add(new Label{Text="OEMK",Font=new Font("Segoe UI",38,FontStyle.Bold),ForeColor=fg,TextAlign=ContentAlignment.MiddleCenter,Bounds=new Rectangle(0,126,600,72),BackColor=Color.Transparent});
    splash.Controls.Add(new Label{Text="Yerel 3D Atölye  ·  Tamamen Açık Kaynak",Font=new Font("Segoe UI",12,FontStyle.Bold),ForeColor=sub,TextAlign=ContentAlignment.MiddleCenter,Bounds=new Rectangle(0,202,600,32),BackColor=Color.Transparent});
    splash.Controls.Add(new Label{Text="Bugün neyi 3D’ye dönüştürelim?",Font=new Font("Segoe UI",11),ForeColor=sub,TextAlign=ContentAlignment.MiddleCenter,Bounds=new Rectangle(0,236,600,28),BackColor=Color.Transparent});
    splash.Controls.Add(new Label{Text="Donanım taranıyor  ·  Motorlar hazırlanıyor",Font=new Font("Segoe UI",9.5f),ForeColor=muted,TextAlign=ContentAlignment.MiddleCenter,Bounds=new Rectangle(0,282,600,26),BackColor=Color.Transparent});
    splash.Show();Application.DoEvents();
   }
   if(!File.Exists(Path.Combine(root,"server.mjs")))throw new Exception("OEMK.exe ile Studio klasörünü aynı dizinde tut.");
   if(!Up()){
    string node=Path.Combine(root,@"engines\node.exe");
    if(!File.Exists(node))node="node.exe";
    var start=new ProcessStartInfo(node,"server.mjs"){WorkingDirectory=root,UseShellExecute=false,CreateNoWindow=true};
    Process.Start(start);
    int i=0;while(!Up()&&i++<40)Thread.Sleep(220);
    if(!Up())throw new Exception("Yerel sunucu açılamadı. Kurulumu ve 47639 bağlantı noktasını kontrol et.");
   }
   if(args.Length>0&&args[0]=="--test")return;
   while((DateTime.UtcNow-started).TotalSeconds<2.2){Application.DoEvents();Thread.Sleep(45);}
   if(splash!=null)splash.Close();
   string edge=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86),@"Microsoft\Edge\Application\msedge.exe");
   if(File.Exists(edge))Process.Start(edge,"--app="+url+" --window-size=1440,930");else Process.Start(url);
  }catch(Exception ex){MessageBox.Show(ex.Message,"OEMK",MessageBoxButtons.OK,MessageBoxIcon.Warning);}
 }
}
