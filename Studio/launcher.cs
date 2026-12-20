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
[assembly: AssemblyVersion("1.1.0.0")]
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
    splash=new Form{FormBorderStyle=FormBorderStyle.None,StartPosition=FormStartPosition.CenterScreen,Size=new Size(580,320),TopMost=true,BackColor=Color.FromArgb(226,254,246)};
    splash.Icon=Icon.ExtractAssociatedIcon(Application.ExecutablePath);
    splash.Controls.Add(new PictureBox{Image=Image.FromFile(Path.Combine(root,"web","OEMK.png")),SizeMode=PictureBoxSizeMode.Zoom,Bounds=new Rectangle(241,32,98,98)});
    splash.Controls.Add(new Label{Text="OEMK’ye hoş geldin.",Font=new Font("Segoe UI",22,FontStyle.Bold),ForeColor=Color.FromArgb(11,67,74),TextAlign=ContentAlignment.MiddleCenter,Bounds=new Rectangle(0,135,580,58)});
    splash.Controls.Add(new Label{Text="Bugün neyi 3D’ye dönüştürelim?",Font=new Font("Segoe UI",13),ForeColor=Color.FromArgb(17,91,94),TextAlign=ContentAlignment.MiddleCenter,Bounds=new Rectangle(0,190,580,40)});
    splash.Controls.Add(new Label{Text="Donanım taranıyor  ·  3D atölyen hazırlanıyor",Font=new Font("Segoe UI",10),ForeColor=Color.FromArgb(53,106,122),TextAlign=ContentAlignment.MiddleCenter,Bounds=new Rectangle(0,251,580,34)});
    string theme=Path.Combine(root,"theme.txt");
    if(File.Exists(theme)&&File.ReadAllText(theme)=="dark"){
      splash.BackColor=Color.FromArgb(8,12,15);
      foreach(Control el in splash.Controls)el.ForeColor=Color.FromArgb(179,246,222);
    }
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
   while((DateTime.UtcNow-started).TotalSeconds<2.35){Application.DoEvents();Thread.Sleep(45);}
   if(splash!=null)splash.Close();
   string edge=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86),@"Microsoft\Edge\Application\msedge.exe");
   if(File.Exists(edge))Process.Start(edge,"--app="+url+" --window-size=1440,930");else Process.Start(url);
  }catch(Exception ex){MessageBox.Show(ex.Message,"OEMK",MessageBoxButtons.OK,MessageBoxIcon.Warning);}
 }
}
