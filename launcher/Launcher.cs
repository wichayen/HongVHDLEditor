// HongVHDLEditor.exe: the whole editor in one Windows program, with nothing to install. It is a
// small HTTP server on 127.0.0.1 with the page embedded, and it opens the page in an Edge or Chrome
// app window. It stops by itself once the window has been closed for a while. Started again while its
// window is open, it hands the files to that window, where they open as tabs.
// (The server and window parts come from HongMdEditor.)
//
// Usage: HongVHDLEditor.exe [-n<line>] [file ...] [--port 8790] [--no-browser] [--data folder]
// Build (C# 5 and .NET Framework 4, which come with Windows):
//   powershell -ExecutionPolicy Bypass -File launcher\build.ps1
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

[assembly: AssemblyTitle("HongVHDLEditor")]
[assembly: AssemblyProduct("HongVHDLEditor")]
[assembly: AssemblyVersion("0.1.0.0")]

static class App
{
    const string Title = "HongVHDLEditor";

    // Header every API POST must carry. Browsers will not send a custom header cross-origin
    // without a CORS preflight, which this server never approves, so other web pages cannot
    // drive the API (open/save files) through the user's browser.
    const string ApiHeader = "x-hdl-editor";

    // The page asks for its inbox all the time; with no request for this long the program stops.
    // Closing the window says so (/api/bye).
    const double IdleExitSeconds = 150;

    static readonly Dictionary<string, string> Mime = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
    {
        { ".html", "text/html; charset=utf-8" }, { ".css", "text/css; charset=utf-8" },
        { ".js", "text/javascript; charset=utf-8" }, { ".svg", "image/svg+xml" },
    };

    static readonly UTF8Encoding Utf8Strict = new UTF8Encoding(false, true);
    static readonly UTF8Encoding Utf8 = new UTF8Encoding(false);
    static readonly object Gate = new object(); // one file operation at a time
    static readonly Dictionary<string, byte[]> Resources = new Dictionary<string, byte[]>();

    // Files for the page to open. The page asks (/api/inbox) and is answered as soon as there is
    // something, or after a while with nothing (a long poll). Items are numbered and kept a while:
    // the page asks for those after the last it has seen.
    static readonly object InboxLock = new object();
    static readonly List<Dictionary<string, object>> Inbox = new List<Dictionary<string, object>>();
    static long inboxSeq;
    static readonly string Boot = Guid.NewGuid().ToString("N"); // this run: numbers from an earlier run mean nothing
    sealed class Win
    {
        public int Waiting;
        public DateTime Last = DateTime.MinValue; // when it last asked
        public bool Gone; // it said it was closing
        public string Title = ""; // its title, to bring it to the front
        public long Asks; // how many times it has asked
    }
    static readonly Dictionary<string, Win> Windows = new Dictionary<string, Win>();

    // The session (open tabs, unsaved text, settings), and the port of the running program for the next start to find.
    static string dataDir = System.IO.Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), Title);
    static string PortFile { get { return System.IO.Path.Combine(dataDir, "port"); } }
    static string SessionFile { get { return System.IO.Path.Combine(dataDir, "session.json"); } }
    static int port;
    static long lastSeen = DateTime.UtcNow.Ticks; // last request from the page

    [STAThread]
    static int Main(string[] args)
    {
        int want = 8790, line = 0;
        bool browser = true;
        var files = new List<Dictionary<string, object>>();
        for (int i = 0; i < args.Length; i++)
        {
            int n;
            if (args[i] == "--port" && i + 1 < args.Length) { if (!int.TryParse(args[++i], out want)) return Fail("--port needs a number."); }
            else if (args[i] == "--data" && i + 1 < args.Length) dataDir = Path.GetFullPath(args[++i]);
            else if (args[i] == "--no-browser") browser = false;
            else if (args[i].StartsWith("-n") && int.TryParse(args[i].Substring(2), out n)) line = n; // as Notepad++
            else
            {
                try { files.Add(Obj("path", Path.GetFullPath(args[i]), "line", line)); }
                catch (Exception e) { return Fail("Cannot open " + args[i] + ": " + e.Message); }
                line = 0;
            }
        }
        if (Resource("static/index.html") == null)
            return Fail("This program was built without its page (static/index.html). Build it again with launcher\\build.ps1.");
        try { Directory.CreateDirectory(dataDir); }
        catch (Exception e) { return Fail("Cannot use the folder " + dataDir + ": " + e.Message); }

        // Already running with its window open: open these there, in tabs.
        if (browser && Forward(files)) return 0;
        PutInbox(files);

        TcpListener listener = Bind(want);
        if (listener == null) return Fail("Could not listen on 127.0.0.1.");
        port = ((IPEndPoint)listener.LocalEndpoint).Port;
        if (browser)
        {
            try { System.IO.File.WriteAllText(PortFile, port.ToString()); }
            catch (Exception) { } // the next start opens its own window instead
            OpenWindow("http://127.0.0.1:" + port + "/");
            Touch(60); // time for the window to open
            new Thread(() =>
            {
                while (true)
                {
                    DateTime before = DateTime.UtcNow;
                    Thread.Sleep(2000);
                    // The PC slept meanwhile: give the page time to ask again.
                    if ((DateTime.UtcNow - before).TotalSeconds > 15) Touch(0);
                    if (new TimeSpan(DateTime.UtcNow.Ticks - Interlocked.Read(ref lastSeen)).TotalSeconds <= IdleExitSeconds) continue;
                    try { if (System.IO.File.ReadAllText(PortFile).Trim() == port.ToString()) System.IO.File.Delete(PortFile); }
                    catch (Exception) { } // gone already, or another start's
                    lock (Gate) Environment.Exit(0); // not in the middle of writing a file
                }
            }) { IsBackground = true }.Start();
        }
        while (true)
        {
            TcpClient client = listener.AcceptTcpClient();
            new Thread(() => Serve(client)) { IsBackground = true }.Start();
        }
    }

    /// <summary>The asked port or one of the next 19 (another note open), else any free port.
    /// Nearby fixed ports keep the page's saved settings (theme, outline ...), kept per port.</summary>
    static TcpListener Bind(int want)
    {
        var ports = new List<int>();
        if (want != 0) for (int p = want; p < want + 20; p++) ports.Add(p);
        ports.Add(0);
        foreach (int p in ports)
        {
            try
            {
                var l = new TcpListener(IPAddress.Loopback, p) { ExclusiveAddressUse = true };
                l.Start();
                return l;
            }
            catch (SocketException)
            {
                // busy: try the next one
            }
        }
        return null;
    }

    static void Touch(double aheadSeconds)
    {
        Interlocked.Exchange(ref lastSeen, DateTime.UtcNow.AddSeconds(aheadSeconds).Ticks);
    }

    // ------------------------------------------------------------------ HTTP

    sealed class Request
    {
        public string Method, Path;
        public Dictionary<string, string> Headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        public byte[] Body = new byte[0];
    }

    sealed class Reply
    {
        public int Status = 200;
        public string Type = "text/plain; charset=utf-8";
        public byte[] Body = new byte[0];
        public bool Cache;
    }

    static void Serve(TcpClient client)
    {
        using (client)
        {
            try
            {
                client.ReceiveTimeout = 30000;
                client.SendTimeout = 30000;
                NetworkStream stream = client.GetStream();
                Request req = Read(stream);
                if (req == null) return;
                Reply res;
                try
                {
                    res = Route(req);
                }
                catch (Exception e) // report to the page instead of dropping the connection
                {
                    res = Json(Obj("error", e.GetType().Name + ": " + e.Message), 500);
                }
                Write(stream, res);
            }
            catch (IOException)
            {
                // the browser went away
            }
            catch (SocketException)
            {
            }
        }
    }

    static Request Read(NetworkStream stream)
    {
        var buf = new MemoryStream();
        var chunk = new byte[16384];
        int headerEnd = -1;
        while (headerEnd < 0)
        {
            int n = stream.Read(chunk, 0, chunk.Length);
            if (n <= 0) return null;
            buf.Write(chunk, 0, n);
            headerEnd = Find(buf.GetBuffer(), (int)buf.Length, Encoding.ASCII.GetBytes("\r\n\r\n"));
            if (headerEnd < 0 && buf.Length > 65536) return null;
        }
        byte[] all = buf.ToArray();
        string[] lines = Encoding.ASCII.GetString(all, 0, headerEnd).Split(new[] { "\r\n" }, StringSplitOptions.None);
        string[] first = lines[0].Split(' ');
        if (first.Length < 2) return null;
        var req = new Request { Method = first[0].ToUpperInvariant() };
        string target = first[1];
        int q = target.IndexOfAny(new[] { '?', '#' });
        req.Path = Uri.UnescapeDataString(q >= 0 ? target.Substring(0, q) : target);
        for (int i = 1; i < lines.Length; i++)
        {
            int c = lines[i].IndexOf(':');
            if (c > 0) req.Headers[lines[i].Substring(0, c).Trim()] = lines[i].Substring(c + 1).Trim();
        }
        string lenText;
        int length = 0;
        if (req.Headers.TryGetValue("Content-Length", out lenText)) int.TryParse(lenText, out length);
        if (length < 0 || length > 256 * 1024 * 1024) return null;
        var body = new byte[length];
        int have = Math.Min(length, all.Length - (headerEnd + 4));
        Array.Copy(all, headerEnd + 4, body, 0, have);
        while (have < length)
        {
            int n = stream.Read(body, have, length - have);
            if (n <= 0) return null;
            have += n;
        }
        req.Body = body;
        return req;
    }

    static int Find(byte[] data, int count, byte[] what)
    {
        for (int i = 0; i + what.Length <= count; i++)
        {
            int j = 0;
            while (j < what.Length && data[i + j] == what[j]) j++;
            if (j == what.Length) return i;
        }
        return -1;
    }

    static void Write(NetworkStream stream, Reply res)
    {
        var head = new StringBuilder();
        head.Append("HTTP/1.1 ").Append(res.Status).Append(' ').Append(Reason(res.Status)).Append("\r\n");
        head.Append("Content-Type: ").Append(res.Type).Append("\r\n");
        head.Append("Content-Length: ").Append(res.Body.Length).Append("\r\n");
        head.Append("Cache-Control: ").Append(res.Cache ? "max-age=3600" : "no-store").Append("\r\n");
        // Scripts only from this program: nothing written in a source file or a diagram can run.
        head.Append("Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'\r\n");
        head.Append("X-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n");
        byte[] h = Encoding.ASCII.GetBytes(head.ToString());
        stream.Write(h, 0, h.Length);
        stream.Write(res.Body, 0, res.Body.Length);
        stream.Flush();
    }

    static string Reason(int status)
    {
        switch (status)
        {
            case 200: return "OK";
            case 204: return "No Content";
            case 403: return "Forbidden";
            case 404: return "Not Found";
            default: return "Error";
        }
    }

    static Reply Text(int status, string text)
    {
        return new Reply { Status = status, Body = Utf8.GetBytes(text) };
    }

    static Reply Json(object value, int status = 200)
    {
        var s = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
        return new Reply { Status = status, Type = "application/json; charset=utf-8", Body = Utf8.GetBytes(s.Serialize(value)) };
    }

    static Dictionary<string, object> Obj(params object[] kv)
    {
        var d = new Dictionary<string, object>();
        for (int i = 0; i + 1 < kv.Length; i += 2) d[(string)kv[i]] = kv[i + 1];
        return d;
    }

    static Reply File(byte[] data, string name, bool cache)
    {
        string type;
        if (!Mime.TryGetValue(System.IO.Path.GetExtension(name), out type)) type = "application/octet-stream";
        return new Reply { Type = type, Body = data, Cache = cache };
    }

    /// <summary>A file built into the program (build.ps1 embeds static/ and the libraries).</summary>
    static byte[] Resource(string name)
    {
        lock (Resources)
        {
            byte[] data;
            if (Resources.TryGetValue(name, out data)) return data;
            using (Stream s = Assembly.GetExecutingAssembly().GetManifestResourceStream(name))
            {
                if (s == null) return null;
                var m = new MemoryStream();
                s.CopyTo(m);
                data = m.ToArray();
            }
            Resources[name] = data;
            return data;
        }
    }

    // ------------------------------------------------------------------ routes

    static Reply Route(Request req)
    {
        // Only answer requests addressed to this local server (blocks DNS-rebinding tricks).
        string host;
        req.Headers.TryGetValue("Host", out host);
        host = (host ?? "").ToLowerInvariant();
        if (host != "127.0.0.1:" + port && host != "localhost:" + port) return Text(403, "Forbidden");

        if (req.Method == "GET") return Get(req.Path);
        if (req.Method != "POST") return Text(404, "Not found");
        if (req.Path == "/api/bye")
        {
            // The window is closing (sendBeacon, which cannot add headers). It only shortens the
            // idle wait: a page that is still open pings again and keeps the program running.
            // Its body is the window's id. Only the last window closing lets the program stop soon.
            string win = Utf8.GetString(req.Body, 0, Math.Min(req.Body.Length, 64));
            bool last;
            lock (InboxLock)
            {
                Win w;
                if (Windows.TryGetValue(win, out w)) w.Gone = true;
                last = !AnyLive(win);
            }
            long soon = DateTime.UtcNow.AddSeconds(8 - IdleExitSeconds).Ticks;
            if (last && soon < Interlocked.Read(ref lastSeen)) Interlocked.Exchange(ref lastSeen, soon);
            return new Reply { Status = 204 };
        }
        string api;
        if (!req.Headers.TryGetValue(ApiHeader, out api) || api != "1") return Text(403, "Forbidden");
        Touch(0);
        var body = req.Body.Length == 0 ? null
            : new JavaScriptSerializer { MaxJsonLength = int.MaxValue }.DeserializeObject(Utf8Strict.GetString(req.Body)) as Dictionary<string, object>;
        return Post(req.Path, body ?? new Dictionary<string, object>());
    }

    static Reply Get(string path)
    {
        Touch(0);
        if (path == "/") path = "/static/index.html";
        if (path.StartsWith("/static/"))
        {
            byte[] data = Resource(path.Substring(1));
            if (data != null) return File(data, path, false);
        }
        return Text(404, "Not found");
    }

    static string Str(Dictionary<string, object> req, string key) { return Convert.ToString(Get(req, key) ?? ""); }

    static Reply Post(string path, Dictionary<string, object> req)
    {
        string p = Str(req, "path");
        switch (path)
        {
            case "/api/version":
            {
                byte[] b = Resource("build.json");
                var info = b == null ? null : new JavaScriptSerializer().DeserializeObject(Utf8.GetString(b)) as Dictionary<string, object>;
                info = info ?? new Dictionary<string, object>();
                info["version"] = Assembly.GetExecutingAssembly().GetName().Version.ToString(3);
                return Json(info);
            }
            case "/api/inbox":
            {
                long after = Str(req, "boot") == Boot ? Convert.ToInt64(Get(req, "after") ?? 0) : 0;
                return Json(Obj("boot", Boot, "items", TakeInbox(after, Truthy(Get(req, "wait")), Str(req, "title"), Str(req, "window"))));
            }
            case "/api/forward":
            {
                // Another start of the program hands over its files (see Forward).
                if (!PageLive()) return Json(Obj("ok", false));
                var items = new List<Dictionary<string, object>>();
                var list = Get(req, "files") as object[];
                if (list != null) foreach (object f in list) items.Add((Dictionary<string, object>)f);
                long seq = PutInbox(items);
                string title = "";
                if (items.Count > 0) title = TakenBy(seq);
                else lock (InboxLock) foreach (var w in Windows.Values) if (!w.Gone) title = w.Title;
                return Json(Obj("ok", true, "app", Title, "title", title));
            }
            case "/api/find": return Json(FindInFiles(req)); // may take long: does not hold up the others
            case "/api/stat":
            {
                var stamps = new List<object>();
                foreach (object f in Get(req, "paths") as object[] ?? new object[0]) stamps.Add(Stamp(Convert.ToString(f)));
                return Json(Obj("stamps", stamps));
            }
            case "/api/open":
            {
                string got = Ask("open", "", Str(req, "dir"));
                return Json(Obj("paths", got == "" ? new string[0] : got.Split('\n')));
            }
            case "/api/folder": return Json(Obj("path", AskFolder(Str(req, "dir"))));
        }
        if (path == "/api/save" && (p == "" || Truthy(Get(req, "as"))))
        {
            p = Ask("save", Str(req, "name"), p != "" ? System.IO.Path.GetDirectoryName(p) : Str(req, "dir"));
            if (p == "") return Json(Obj("cancelled", true));
            req["force"] = true; // the dialog has asked already
        }
        lock (Gate)
            switch (path)
            {
                case "/api/read": return Json(ReadDoc(System.IO.Path.GetFullPath(p), Str(req, "encoding")));
                case "/api/save": return Json(SaveDoc(System.IO.Path.GetFullPath(p), req));
                case "/api/list": return Json(ListFolder(System.IO.Path.GetFullPath(p)));
                case "/api/reveal":
                    if (!System.IO.File.Exists(p) && !Directory.Exists(p)) return Json(Obj("error", "Not found: " + p));
                    Process.Start("explorer.exe", "/select,\"" + System.IO.Path.GetFullPath(p) + "\"");
                    return Json(Obj("ok", true));
                case "/api/session": return Json(Obj("text", System.IO.File.Exists(SessionFile) ? System.IO.File.ReadAllText(SessionFile, Utf8) : ""));
                case "/api/session/save":
                {
                    // Written beside and swapped in, so a crash cannot leave half a session.
                    string tmp = SessionFile + ".tmp";
                    System.IO.File.WriteAllText(tmp, Str(req, "text"), Utf8);
                    if (System.IO.File.Exists(SessionFile)) System.IO.File.Replace(tmp, SessionFile, SessionFile + ".bak");
                    else System.IO.File.Move(tmp, SessionFile);
                    return Json(Obj("ok", true));
                }
            }
        return Text(404, "Not found");
    }

    // ------------------------------------------------------------------ inbox

    static long PutInbox(List<Dictionary<string, object>> items, string to = null)
    {
        lock (InboxLock)
        {
            foreach (var item in items)
            {
                item["seq"] = ++inboxSeq;
                item["to"] = to;
                Inbox.Add(item);
            }
            if (Inbox.Count > 1000) Inbox.RemoveRange(0, Inbox.Count - 1000);
            Monitor.PulseAll(InboxLock);
            return inboxSeq;
        }
    }

    /// <summary>The title of the window that took item `seq` (waiting a little for one to), or "".
    /// The title it has with the file open: it asks again at once, with that title.</summary>
    static string TakenBy(long seq)
    {
        DateTime end = DateTime.UtcNow.AddSeconds(2);
        lock (InboxLock)
        {
            string to = null;
            while (to == null)
            {
                var item = Inbox.Find(i => (long)i["seq"] == seq);
                if (item == null) return "";
                to = (string)item["to"];
                if (to != null) break;
                int left = (int)(end - DateTime.UtcNow).TotalMilliseconds;
                if (left <= 0) return "";
                Monitor.Wait(InboxLock, left);
            }
            Win w;
            if (!Windows.TryGetValue(to, out w)) return "";
            long asks = w.Asks;
            DateTime until = DateTime.UtcNow.AddSeconds(1.5);
            while (w.Asks == asks)
            {
                int left = (int)(until - DateTime.UtcNow).TotalMilliseconds;
                if (left <= 0) break;
                Monitor.Wait(InboxLock, left);
            }
            return w.Title;
        }
    }

    /// <summary>The items after `after` for this window: its own, and those no window has taken.</summary>
    static List<Dictionary<string, object>> InboxFor(string win, long after)
    {
        return Inbox.FindAll(i => (long)i["seq"] > after && ((string)i["to"] ?? win) == win);
    }

    static List<object> TakeInbox(long after, bool wait, string title, string win)
    {
        lock (InboxLock)
        {
            Win w;
            if (!Windows.TryGetValue(win, out w)) Windows[win] = w = new Win();
            w.Gone = false;
            if (title != "") w.Title = title;
            w.Asks++;
            Monitor.PulseAll(InboxLock); // for TakenBy
            if (wait && InboxFor(win, after).Count == 0)
            {
                w.Waiting++;
                Monitor.Wait(InboxLock, 25000);
                w.Waiting--;
            }
            w.Last = DateTime.UtcNow;
            var taken = InboxFor(win, after).ConvertAll(i =>
            {
                i["to"] = win; // taken: this window's from now on
                var copy = new Dictionary<string, object>(i);
                copy.Remove("to");
                return (object)copy;
            });
            if (taken.Count > 0) Monitor.PulseAll(InboxLock); // for TakenBy
            return taken;
        }
    }

    /// <summary>A window (other than `skip`) is open and asking. Call with InboxLock held.</summary>
    static bool AnyLive(string skip = null)
    {
        foreach (var kv in Windows)
            if (kv.Key != skip && !kv.Value.Gone && (kv.Value.Waiting > 0 || (DateTime.UtcNow - kv.Value.Last).TotalSeconds < 5)) return true;
        return false;
    }

    /// <summary>A page is open and asking, so what is put in the inbox now reaches it.</summary>
    static bool PageLive()
    {
        lock (InboxLock) return AnyLive();
    }

    // ------------------------------------------------------------------ one window

    /// <summary>Hands the files to the program already running, if its window is open, and brings
    /// that window to the front. False: none is running (or it does not answer), so open one.</summary>
    static bool Forward(List<Dictionary<string, object>> files)
    {
        // This process was started by the user, so Windows lets it bring the other window forward.
        try
        {
            int running = int.Parse(System.IO.File.ReadAllText(PortFile).Trim());
            byte[] data = Utf8.GetBytes(new JavaScriptSerializer { MaxJsonLength = int.MaxValue }.Serialize(Obj("files", files)));
            var http = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + running + "/api/forward");
            http.Method = "POST";
            http.ContentType = "application/json";
            http.Headers[ApiHeader] = "1";
            http.Timeout = 5000;
            http.ReadWriteTimeout = 5000;
            http.Proxy = null;
            using (Stream s = http.GetRequestStream()) s.Write(data, 0, data.Length);
            string reply;
            using (var res = (HttpWebResponse)http.GetResponse())
            using (var r = new StreamReader(res.GetResponseStream(), Utf8)) reply = r.ReadToEnd();
            var j = new JavaScriptSerializer().DeserializeObject(reply) as Dictionary<string, object>;
            if (j == null || !Truthy(Get(j, "ok")) || Convert.ToString(Get(j, "app")) != Title) return false;
            FrontWindow(Convert.ToString(Get(j, "title") ?? ""));
            return true;
        }
        catch (Exception)
        {
            return false; // not running any more, or another program on that port
        }
    }

    delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsProc proc, IntPtr lParam);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int max);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hWnd, StringBuilder text, int max);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hWnd, int cmd);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hWnd);

    /// <summary>The editor's window (Edge or Chrome app window titled as the page): to the front.</summary>
    static void FrontWindow(string title)
    {
        IntPtr exact = IntPtr.Zero, like = IntPtr.Zero;
        EnumWindows((h, _) =>
        {
            if (!IsWindowVisible(h)) return true;
            var cls = new StringBuilder(64);
            GetClassName(h, cls, cls.Capacity);
            if (cls.ToString() != "Chrome_WidgetWin_1") return true;
            var text = new StringBuilder(512);
            GetWindowText(h, text, text.Capacity);
            string t = text.ToString();
            if (title != "" && t == title) exact = h;
            else if (like == IntPtr.Zero && t.EndsWith(" - HongVHDLEditor")) like = h;
            return exact == IntPtr.Zero;
        }, IntPtr.Zero);
        IntPtr w = exact != IntPtr.Zero ? exact : like;
        if (w == IntPtr.Zero) return;
        if (IsIconic(w)) ShowWindow(w, 9); // SW_RESTORE
        SetForegroundWindow(w);
    }

    static object Get(Dictionary<string, object> d, string key)
    {
        object v;
        return d.TryGetValue(key, out v) ? v : null;
    }

    static bool Truthy(object v)
    {
        if (v == null) return false;
        if (v is bool) return (bool)v;
        if (v is string) return ((string)v).Length > 0;
        if (v is int) return (int)v != 0;
        return true;
    }

    // ------------------------------------------------------------------ files

    /// <summary>When the file was last written and how long it is, to notice changes made by other
    /// programs. Null: no such file. The page only compares it.</summary>
    static string Stamp(string path)
    {
        try
        {
            var f = new FileInfo(path);
            return f.Exists ? f.LastWriteTimeUtc.Ticks + ":" + f.Length : null;
        }
        catch (Exception) { return null; }
    }

    static Encoding Named(string name)
    {
        switch (name)
        {
            case "utf-8": case "utf-8-bom": return Utf8Strict;
            case "utf-16le": return new UnicodeEncoding(false, false, true);
            case "utf-16be": return new UnicodeEncoding(true, false, true);
            case "windows-874": case "windows-1252": case "shift_jis": case "iso-8859-1":
                return Encoding.GetEncoding(name, new EncoderExceptionFallback(), new DecoderReplacementFallback("\uFFFD"));
        }
        throw new ArgumentException("Unknown encoding " + name);
    }

    static byte[] Bom(string name)
    {
        return name == "utf-8-bom" ? new byte[] { 0xEF, 0xBB, 0xBF } : name == "utf-16le" ? new byte[] { 0xFF, 0xFE } : name == "utf-16be" ? new byte[] { 0xFE, 0xFF } : new byte[0];
    }

    static bool Starts(byte[] raw, byte[] with)
    {
        if (with.Length == 0 || raw.Length < with.Length) return false;
        for (int i = 0; i < with.Length; i++) if (raw[i] != with[i]) return false;
        return true;
    }

    static bool Same(byte[] a, byte[] b)
    {
        if (a.Length != b.Length) return false;
        for (int i = 0; i < a.Length; i++) if (a[i] != b[i]) return false;
        return true;
    }

    /// <summary>The text in the named encoding, or null when bytes would be lost.</summary>
    static string Decode(byte[] raw, string name)
    {
        try
        {
            byte[] bom = Bom(name);
            int skip = Starts(raw, bom) ? bom.Length : 0;
            Encoding e = Named(name);
            string text = e.GetString(raw, skip, raw.Length - skip);
            if (!name.StartsWith("utf-") && !Same(e.GetBytes(text), raw)) return null;
            return text;
        }
        catch (ArgumentException) { return null; } // DecoderFallbackException and EncoderFallbackException are of this kind
    }

    /// <summary>What the file is written in: its mark, else UTF-8 if it reads as that, else Thai, else Western.</summary>
    static string Guess(byte[] raw, out string text)
    {
        foreach (string name in new[] { "utf-8-bom", "utf-16le", "utf-16be" })
            if (Starts(raw, Bom(name)) && (text = Decode(raw, name)) != null) return name;
        foreach (string name in new[] { "utf-8", "windows-874", "windows-1252" })
            if ((text = Decode(raw, name)) != null) return name;
        text = Decode(raw, "iso-8859-1"); // every byte is a character here
        return "iso-8859-1";
    }

    static Dictionary<string, object> ReadDoc(string path, string encoding)
    {
        if (Directory.Exists(path)) return Obj("error", path + " is a folder");
        if (!System.IO.File.Exists(path)) return Obj("missing", true, "path", path, "name", System.IO.Path.GetFileName(path));
        string stamp = Stamp(path);
        if (new FileInfo(path).Length > 64 * 1024 * 1024) return Obj("error", "The file is larger than 64 MB");
        byte[] raw;
        // Simulators keep their files open: read them all the same.
        using (var s = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
        {
            var m = new MemoryStream();
            s.CopyTo(m);
            raw = m.ToArray();
        }
        string text;
        if (encoding != "")
        {
            text = Decode(raw, encoding);
            if (text == null) return Obj("error", "The file cannot be read as " + encoding + " without losing characters");
        }
        else encoding = Guess(raw, out text);
        if (text.IndexOf('\0') >= 0) return Obj("error", System.IO.Path.GetFileName(path) + " is not a text file");
        int crlf = 0, lf = 0, cr = 0;
        for (int i = 0; i < text.Length; i++)
            if (text[i] == '\r') { if (i + 1 < text.Length && text[i + 1] == '\n') { crlf++; i++; } else cr++; }
            else if (text[i] == '\n') lf++;
        string eol = crlf + lf + cr == 0 ? "" : crlf >= lf && crlf >= cr ? "\r\n" : lf >= cr ? "\n" : "\r";
        bool mixed = (crlf > 0 ? 1 : 0) + (lf > 0 ? 1 : 0) + (cr > 0 ? 1 : 0) > 1;
        return Obj("path", path, "name", System.IO.Path.GetFileName(path), "text", text.Replace("\r\n", "\n").Replace('\r', '\n'), "encoding", encoding, "eol", eol, "mixed", mixed,
            "stamp", stamp, "readOnly", (System.IO.File.GetAttributes(path) & FileAttributes.ReadOnly) != 0);
    }

    static Dictionary<string, object> SaveDoc(string path, Dictionary<string, object> req)
    {
        // Another program wrote the file since the page read it: do not overwrite that unless told to.
        if (!Truthy(Get(req, "force")) && Stamp(path) != null && Stamp(path) != Get(req, "stamp") as string) return Obj("conflict", true);
        string encoding = Str(req, "encoding"), eol = Str(req, "eol");
        string text = Str(req, "text").Replace("\r\n", "\n");
        if (eol != "\n" && eol != "") text = text.Replace("\n", eol);
        byte[] body;
        try { body = Named(encoding).GetBytes(text); }
        catch (EncoderFallbackException e)
        {
            string c = e.CharUnknownHigh != 0 ? "" + e.CharUnknownHigh + e.CharUnknownLow : "" + e.CharUnknown;
            return Obj("lossy", c, "path", path);
        }
        byte[] bom = Bom(encoding), all = new byte[bom.Length + body.Length];
        bom.CopyTo(all, 0);
        body.CopyTo(all, bom.Length);
        // Into the same file, not a new one in its place, which would lose its attributes and links.
        // SetLength comes last, so a full disk is noticed before anything is cut off.
        using (var s = new FileStream(path, FileMode.OpenOrCreate, FileAccess.Write, FileShare.Read))
        {
            s.Write(all, 0, all.Length);
            s.SetLength(all.Length);
        }
        return Obj("path", path, "name", System.IO.Path.GetFileName(path), "stamp", Stamp(path));
    }

    static Dictionary<string, object> ListFolder(string dir)
    {
        if (!Directory.Exists(dir)) return Obj("error", "No such folder: " + dir);
        var entries = new List<object>();
        foreach (string kind in new[] { "dir", "file" })
        {
            string[] all = kind == "dir" ? Directory.GetDirectories(dir) : Directory.GetFiles(dir);
            Array.Sort(all, StringComparer.CurrentCultureIgnoreCase);
            foreach (string f in all)
            {
                string name = System.IO.Path.GetFileName(f);
                if (!name.StartsWith(".")) entries.Add(Obj("name", name, "path", f, "dir", kind == "dir"));
            }
        }
        return Obj("path", dir, "name", System.IO.Path.GetFileName(dir.TrimEnd('\\')), "entries", entries);
    }

    static Dictionary<string, object> FindInFiles(Dictionary<string, object> req)
    {
        string what = Str(req, "query"), root = System.IO.Path.GetFullPath(Str(req, "dir"));
        if (what == "") return Obj("error", "Nothing to find");
        if (!Directory.Exists(root)) return Obj("error", "No such folder: " + root);
        string pattern = Truthy(Get(req, "regex")) ? what : Regex.Escape(what);
        if (Truthy(Get(req, "word"))) pattern = @"(?<!\w)(?:" + pattern + @")(?!\w)";
        Regex re;
        try { re = new Regex(pattern, (Truthy(Get(req, "case")) ? 0 : RegexOptions.IgnoreCase) | RegexOptions.CultureInvariant, TimeSpan.FromSeconds(2)); }
        catch (ArgumentException e) { return Obj("error", e.Message); }
        var masks = new List<Regex>();
        foreach (string m in Str(req, "filter").Split(new[] { ';', ',', ' ' }, StringSplitOptions.RemoveEmptyEntries))
            masks.Add(new Regex("^" + Regex.Escape(m).Replace("\\*", ".*").Replace("\\?", ".") + "$", RegexOptions.IgnoreCase));
        var files = new List<object>();
        int hits = 0, searched = 0, skipped = 0;
        var folders = new Stack<string>();
        folders.Push(root);
        while (folders.Count > 0 && hits < 5000)
        {
            string dir = folders.Pop();
            string[] here, below;
            try { here = Directory.GetFiles(dir); below = Directory.GetDirectories(dir); }
            catch (Exception) { skipped++; continue; }
            Array.Sort(here, StringComparer.CurrentCultureIgnoreCase);
            Array.Sort(below, StringComparer.CurrentCultureIgnoreCase);
            Array.Reverse(below);
            // Not into .git and the like, nor through links, which may lead round in circles.
            foreach (string d in below)
                if (!System.IO.Path.GetFileName(d).StartsWith(".") && (new DirectoryInfo(d).Attributes & FileAttributes.ReparsePoint) == 0) folders.Push(d);
            foreach (string f in here)
            {
                if (hits >= 5000) break;
                if (masks.Count > 0 && !masks.Exists(m => m.IsMatch(System.IO.Path.GetFileName(f)))) continue;
                Dictionary<string, object> doc;
                try { doc = ReadDoc(f, ""); }
                catch (Exception) { skipped++; continue; }
                if (!doc.ContainsKey("text")) { skipped++; continue; }
                searched++;
                string[] lines = ((string)doc["text"]).Split('\n');
                var found = new List<object>();
                for (int i = 0; i < lines.Length && hits < 5000; i++)
                {
                    Match m;
                    try { m = re.Match(lines[i]); }
                    catch (RegexMatchTimeoutException) { return Obj("error", "The expression takes too long"); }
                    if (!m.Success || m.Length == 0) continue;
                    hits++;
                    int cut = Math.Max(0, m.Index - 100);
                    found.Add(Obj("line", i + 1, "col", m.Index, "len", m.Length, "at", m.Index - cut, "text", lines[i].Substring(cut, Math.Min(300, lines[i].Length - cut))));
                }
                if (found.Count > 0) files.Add(Obj("path", f, "hits", found));
            }
        }
        return Obj("files", files, "hits", hits, "searched", searched, "skipped", skipped, "more", hits >= 5000);
    }

    // ------------------------------------------------------------------ dialogs

    /// <summary>Runs a dialog on its own STA thread, above the editor window.</summary>
    static string Dialog(Func<Form, string> show)
    {
        string result = "";
        Exception error = null;
        var t = new Thread(() =>
        {
            try
            {
                Rectangle area = Screen.PrimaryScreen.WorkingArea;
                using (var owner = new Form
                {
                    TopMost = true, ShowInTaskbar = false, FormBorderStyle = FormBorderStyle.None, Opacity = 0,
                    StartPosition = FormStartPosition.Manual, Size = new Size(1, 1),
                    Location = new Point(area.Left + area.Width / 2, area.Top + area.Height / 3),
                })
                {
                    owner.Show();
                    owner.Activate();
                    result = show(owner);
                }
            }
            catch (Exception e) { error = e; }
        });
        t.SetApartmentState(ApartmentState.STA);
        t.Start();
        while (!t.Join(20000)) Touch(0); // a dialog may stay open for long
        if (error != null) throw error;
        return result;
    }

    static string Ask(string mode, string initial, string dir)
    {
        const string types = "HDL files (*.vhd;*.vhdl;*.v;*.vh;*.sv;*.svh)|*.vhd;*.vhdl;*.vho;*.vht;*.v;*.vh;*.vo;*.vt;*.sv;*.svh"
            + "|VHDL (*.vhd;*.vhdl)|*.vhd;*.vhdl|Verilog (*.v;*.vh)|*.v;*.vh|SystemVerilog (*.sv;*.svh)|*.sv;*.svh|All files (*.*)|*.*";
        return Dialog(owner =>
        {
            FileDialog d;
            if (mode == "open") d = new OpenFileDialog { Title = "Open", Filter = types, Multiselect = true };
            else
            {
                string ext = System.IO.Path.GetExtension(initial).ToLowerInvariant();
                int index = ext == ".vhd" || ext == ".vhdl" ? 2 : ext == ".v" || ext == ".vh" ? 3 : ext == ".sv" || ext == ".svh" ? 4 : 5;
                d = new SaveFileDialog { Title = "Save as", Filter = types, FilterIndex = index, FileName = initial, AddExtension = true };
            }
            using (d)
            {
                if (dir != "" && Directory.Exists(dir)) d.InitialDirectory = dir;
                if (d.ShowDialog(owner) != DialogResult.OK) return "";
                return d is OpenFileDialog ? string.Join("\n", ((OpenFileDialog)d).FileNames) : d.FileName;
            }
        });
    }

    // The folder dialog of Windows Vista and later, which .NET Framework 4 does not offer itself.
    [ComImport, Guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7")] class FileOpenDialogCom { }
    [ComImport, Guid("42f85136-db7e-439c-85f1-e4075d135fc8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IFileDialog
    {
        [PreserveSig] int Show(IntPtr parent);
        void SetFileTypes(); void SetFileTypeIndex(); void GetFileTypeIndex(); void Advise(); void Unadvise();
        void SetOptions(uint options);
        void GetOptions(out uint options);
        void SetDefaultFolder(IShellItem item);
        void SetFolder(IShellItem item);
        void GetFolder(out IShellItem item);
        void GetCurrentSelection(out IShellItem item);
        void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string name);
        void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string name);
        void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string title);
        void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string text);
        void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string text);
        void GetResult(out IShellItem item);
    }
    [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IShellItem
    {
        void BindToHandler(); void GetParent();
        void GetDisplayName(uint form, [MarshalAs(UnmanagedType.LPWStr)] out string name);
    }
    [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
    static extern void SHCreateItemFromParsingName(string path, IntPtr bind, [In] ref Guid iid, out IShellItem item);

    static string AskFolder(string dir)
    {
        return Dialog(owner =>
        {
            var d = (IFileDialog)new FileOpenDialogCom();
            uint options;
            d.GetOptions(out options);
            d.SetOptions(options | 0x20 | 0x40); // pick folders, of the file system
            d.SetTitle("Open folder as workspace");
            IShellItem item;
            if (dir != "" && Directory.Exists(dir))
            {
                Guid iid = typeof(IShellItem).GUID;
                SHCreateItemFromParsingName(dir, IntPtr.Zero, ref iid, out item);
                d.SetFolder(item);
            }
            if (d.Show(owner.Handle) != 0) return "";
            d.GetResult(out item);
            string path;
            item.GetDisplayName(0x80058000, out path);
            return path;
        });
    }

    // ------------------------------------------------------------------ window

    /// <summary>Edge or Chrome as an app window (no tabs or address bar), else the default browser.</summary>
    static void OpenWindow(string url)
    {
        string[] roots =
        {
            Environment.GetEnvironmentVariable("ProgramFiles(x86)"), Environment.GetEnvironmentVariable("ProgramFiles"),
            Environment.GetEnvironmentVariable("LOCALAPPDATA"),
        };
        string[] names = { @"Microsoft\Edge\Application\msedge.exe", @"Google\Chrome\Application\chrome.exe" };
        foreach (string name in names)
            foreach (string root in roots)
            {
                if (string.IsNullOrEmpty(root)) continue;
                string exe = System.IO.Path.Combine(root, name);
                if (!System.IO.File.Exists(exe)) continue;
                Process.Start(new ProcessStartInfo(exe, "--app=" + url + " --window-size=1400,920") { UseShellExecute = false });
                return;
            }
        Process.Start(url);
    }

    static int Fail(string message)
    {
        MessageBox.Show(message, Title, MessageBoxButtons.OK, MessageBoxIcon.Error);
        return 1;
    }
}
