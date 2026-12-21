Add-Type -AssemblyName System.Windows.Forms
[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false)
$dlg = New-Object System.Windows.Forms.FolderBrowserDialog
$dlg.Description='Three.js proje klasorunu secin'
$dlg.RootFolder='Desktop'
$dlg.ShowNewFolderButton=$false
try {
 if($dlg.ShowDialog() -eq 'OK'){[Console]::Write($dlg.SelectedPath)}
} finally {$dlg.Dispose()}
