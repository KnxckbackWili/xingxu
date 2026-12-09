using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: AssemblyTitle(Program.ProductName)]
[assembly: AssemblyProduct(Program.ProductName)]
[assembly: AssemblyVersion("4.0.2.0")]
[assembly: AssemblyFileVersion("4.0.2.0")]

internal static class Program
{
    internal const string ProductName = "AGV海外项目管理";
    internal static readonly Uri Home = new Uri("https://xingxu-v4.arrowwood.top:8773/");
    internal const string RuntimePage = "https://developer.microsoft.com/microsoft-edge/webview2/";

    internal static bool IsWorkspaceUrl(string address)
    {
        Uri target;
        return Uri.TryCreate(address, UriKind.Absolute, out target) &&
            String.Equals(target.Scheme, Home.Scheme, StringComparison.OrdinalIgnoreCase) &&
            String.Equals(target.IdnHost, Home.IdnHost, StringComparison.OrdinalIgnoreCase) &&
            target.Port == Home.Port && target.UserInfo.Length == 0;
    }

    [STAThread]
    private static void Main()
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        CoreWebView2Environment.SetLoaderDllFolderPath(AppDomain.CurrentDomain.BaseDirectory);
        using (var main = new WorkspaceWindow())
        {
            main.Shown += async (sender, args) =>
            {
                try
                {
                    string profile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                        "Xingxu", "WebView2");
                    var environment = await CoreWebView2Environment.CreateAsync(null, profile);
                    if (main.IsDisposed) return;
                    await main.AttachAsync(environment);
                    if (!main.IsDisposed) main.NavigateHome();
                }
                catch (WebView2RuntimeNotFoundException)
                {
                    if (main.IsDisposed) return;
                    if (MessageBox.Show(main, "请先安装 Microsoft Edge WebView2 Evergreen 运行时，然后重新打开客户端。现在打开微软下载页吗？",
                        Program.ProductName, MessageBoxButtons.YesNo, MessageBoxIcon.Information) == DialogResult.Yes)
                    {
                        Process.Start(new ProcessStartInfo(RuntimePage) { UseShellExecute = true });
                    }
                    main.Close();
                }
                catch (Exception error)
                {
                    if (main.IsDisposed) return;
                    MessageBox.Show(main, "客户端启动失败。\n" + error.Message, Program.ProductName,
                        MessageBoxButtons.OK, MessageBoxIcon.Error);
                    main.Close();
                }
            };
            Application.Run(main);
        }
    }
}

internal sealed class WorkspaceWindow : Form
{
    private readonly WebView2 browser = new WebView2();
    private CoreWebView2Environment environment;

    internal WorkspaceWindow()
    {
        Text = Program.ProductName;
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        StartPosition = FormStartPosition.CenterScreen;
        AutoScaleMode = AutoScaleMode.Dpi;
        Size = new Size(1280, 850);
        MinimumSize = new Size(560, 420);
        browser.Dock = DockStyle.Fill;
        Controls.Add(browser);
    }

    internal async Task AttachAsync(CoreWebView2Environment shared)
    {
        environment = shared;
        await browser.EnsureCoreWebView2Async(environment);
        if (IsDisposed) return;
        var core = browser.CoreWebView2;
        core.Settings.AreHostObjectsAllowed = false;
        core.Settings.IsWebMessageEnabled = false;
        // WebView2 ships with password saving off; turn it on so the login page offers to remember
        // the account in this client's own profile, the same way Edge does.
        core.Settings.IsPasswordAutosaveEnabled = true;
        core.Settings.IsGeneralAutofillEnabled = true;
        core.NavigationStarting += (sender, args) =>
        {
            if (!Program.IsWorkspaceUrl(args.Uri)) args.Cancel = true;
        };
        core.DocumentTitleChanged += (sender, args) => Text = String.IsNullOrWhiteSpace(core.DocumentTitle)
            ? Program.ProductName : core.DocumentTitle;
        core.NewWindowRequested += OpenPreview;
        core.WindowCloseRequested += (sender, args) => Close();
    }

    internal void NavigateHome()
    {
        browser.CoreWebView2.Navigate(Program.Home.AbsoluteUri);
    }

    private async void OpenPreview(object sender, CoreWebView2NewWindowRequestedEventArgs args)
    {
        args.Handled = true;
        if (!Program.IsWorkspaceUrl(args.Uri)) return;
        var deferral = args.GetDeferral();
        WorkspaceWindow preview = null;
        try
        {
            preview = new WorkspaceWindow();
            preview.Show(this);
            await preview.AttachAsync(environment);
            if (!preview.IsDisposed && !IsDisposed) args.NewWindow = preview.browser.CoreWebView2;
        }
        catch (Exception error)
        {
            if (preview != null) preview.Dispose();
            if (!IsDisposed)
                MessageBox.Show(this, "无法打开预览。\n" + error.Message, Program.ProductName, MessageBoxButtons.OK, MessageBoxIcon.Warning);
        }
        finally { deferral.Complete(); }
    }
}
