using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Text;

// Minimal WebSocket server on the local network. HttpListener would need admin rights, so this uses TcpListener.
class Server
{
    const int Port = 47800;
    readonly string token;
    readonly List<Client> clients = new();
    public Server(string token) => this.token = token;
    public Action<string, Action<string>> Received = (_, _) => { };
    public Func<IEnumerable<string>> Greeting = () => [];
    public int Count { get { lock (clients) return clients.Count; } }

    class Client
    {
        public required WebSocket Socket;
        public Task Sending = Task.CompletedTask;
    }

    public void Start()
    {
        var listener = new TcpListener(IPAddress.Any, Port);
        listener.Start();
        _ = Task.Run(async () =>
        {
            while (true) _ = Handle(await listener.AcceptTcpClientAsync());
        });
    }

    // atsnav://ip,ip:port/token  (adapters with a gateway first)
    public string PairingText()
    {
        var ips = NetworkInterface.GetAllNetworkInterfaces()
            .Where(n => n.OperationalStatus == OperationalStatus.Up && n.NetworkInterfaceType != NetworkInterfaceType.Loopback)
            .Select(n => n.GetIPProperties())
            .OrderByDescending(p => p.GatewayAddresses.Count)
            .SelectMany(p => p.UnicastAddresses)
            .Where(a => a.Address.AddressFamily == AddressFamily.InterNetwork && !a.Address.ToString().StartsWith("169.254."))
            .Select(a => a.Address.ToString());
        return $"atsnav://{string.Join(",", ips)}:{Port}/{token}";
    }

    // Map and route messages must arrive, so they wait their turn behind whatever is being sent.
    public void Queue(string json)
    {
        lock (clients) foreach (var c in clients) Queue(c, json);
    }

    void Queue(Client c, string json)
    {
        var bytes = Encoding.UTF8.GetBytes(json);
        lock (clients)
            if (c.Socket.State == WebSocketState.Open)
                c.Sending = c.Sending.ContinueWith(_ => c.Socket.State == WebSocketState.Open
                    ? c.Socket.SendAsync(bytes, WebSocketMessageType.Text, true, CancellationToken.None)
                    : Task.CompletedTask, TaskScheduler.Default).Unwrap();
    }

    // Skips a phone that has not finished receiving the previous message, so nothing queues up.
    public void Broadcast(string json)
    {
        var bytes = Encoding.UTF8.GetBytes(json);
        lock (clients)
            foreach (var c in clients)
                if (c.Sending.IsCompleted && c.Socket.State == WebSocketState.Open)
                    c.Sending = c.Socket.SendAsync(bytes, WebSocketMessageType.Text, true, CancellationToken.None);
    }

    async Task Handle(TcpClient tcp)
    {
        using var _ = tcp;
        Client? client = null;
        try
        {
            var stream = tcp.GetStream();
            var request = new StringBuilder();
            var one = new byte[1];
            using (var timeout = new CancellationTokenSource(5000))
                while (!request.ToString().EndsWith("\r\n\r\n"))
                {
                    if (request.Length > 4096 || await stream.ReadAsync(one, timeout.Token) == 0) return;
                    request.Append((char)one[0]);
                }

            var lines = request.ToString().Split("\r\n");
            var key = lines.FirstOrDefault(l => l.StartsWith("Sec-WebSocket-Key:", StringComparison.OrdinalIgnoreCase))?.Split(':', 2)[1].Trim();
            if (key is null || !lines[0].StartsWith($"GET /{token} ")) return;
            var accept = Convert.ToBase64String(SHA1.HashData(Encoding.ASCII.GetBytes(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")));
            await stream.WriteAsync(Encoding.ASCII.GetBytes(
                $"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {accept}\r\n\r\n"));

            client = new Client { Socket = WebSocket.CreateFromStream(stream, true, null, TimeSpan.FromSeconds(10)) };
            lock (clients) clients.Add(client);
            foreach (var message in Greeting()) Queue(client, message);
            var buffer = new byte[512];
            while (client.Socket.State == WebSocketState.Open)
            {
                var got = await client.Socket.ReceiveAsync(buffer, CancellationToken.None);
                if (got.MessageType == WebSocketMessageType.Close) break;
                var from = client;
                if (got.EndOfMessage) Received(Encoding.UTF8.GetString(buffer, 0, got.Count), reply => Queue(from, reply));
            }
        }
        catch (Exception e) when (e is IOException or WebSocketException or OperationCanceledException or SocketException) { }
        finally { if (client is not null) lock (clients) clients.Remove(client); }
    }
}
