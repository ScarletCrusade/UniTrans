using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Net.Sockets;
using System.Text;
using System.Threading;

namespace UniTrans.Core.Protocol
{
    /// <summary>
    /// Full-duplex newline-delimited JSON (NDJSON) TCP client connecting the Unity runtime plugin
    /// to the UniTrans Desktop App on 127.0.0.1. Auto-reconnects cleanly with zero Unity version dependencies.
    /// </summary>
    public sealed class IpcClient : IDisposable
    {
        private readonly string _host;
        private readonly int _port;
        private readonly Func<Dictionary<string, object>> _helloFactory;
        private readonly Action<string> _log;

        private readonly ConcurrentQueue<string> _outgoing = new ConcurrentQueue<string>();
        private readonly ConcurrentQueue<Dictionary<string, object>> _incoming = new ConcurrentQueue<Dictionary<string, object>>();
        private readonly AutoResetEvent _sendSignal = new AutoResetEvent(false);

        private volatile bool _running;
        private volatile bool _connected;
        private Thread _workerThread;
        private TcpClient _tcp;

        public bool IsConnected => _connected;

        public IpcClient(string host, int port, Func<Dictionary<string, object>> helloFactory, Action<string> log = null)
        {
            _host = string.IsNullOrEmpty(host) ? "127.0.0.1" : host;
            _port = port > 0 ? port : 39555;
            _helloFactory = helloFactory;
            _log = log;
        }

        public void Start()
        {
            if (_running) return;
            _running = true;
            _workerThread = new Thread(ConnectionLoop)
            {
                IsBackground = true,
                Name = "UniTrans-IPC"
            };
            _workerThread.Start();
        }

        public void Send(Dictionary<string, object> message)
        {
            if (message == null) return;
            try
            {
                var line = MiniJson.Serialize(message);
                _outgoing.Enqueue(line);
                _sendSignal.Set();
            }
            catch (Exception ex)
            {
                _log?.Invoke($"[IPC] Serialize error: {ex.Message}");
            }
        }

        public void SendResponse(string requestId, bool ok, object data = null, string error = null)
        {
            var payload = new Dictionary<string, object>
            {
                ["type"] = "response",
                ["requestId"] = requestId ?? string.Empty,
                ["ok"] = ok
            };
            if (data != null) payload["data"] = data;
            if (!string.IsNullOrEmpty(error)) payload["error"] = error;
            Send(payload);
        }

        /// <summary>
        /// Drain queued incoming commands on Unity's main thread.
        /// </summary>
        public void DrainIncoming(Action<Dictionary<string, object>> handler, int maxPerFrame = 32)
        {
            if (handler == null) return;
            int processed = 0;
            while (processed < maxPerFrame && _incoming.TryDequeue(out var msg))
            {
                processed++;
                try
                {
                    handler(msg);
                }
                catch (Exception ex)
                {
                    _log?.Invoke($"[IPC] Command handler error: {ex.Message}");
                    var reqId = msg.GetString("requestId", "");
                    if (!string.IsNullOrEmpty(reqId))
                        SendResponse(reqId, false, null, ex.Message);
                }
            }
        }

        private void ConnectionLoop()
        {
            while (_running)
            {
                TcpClient client = null;
                try
                {
                    client = new TcpClient { NoDelay = true };
                    var connectTask = client.BeginConnect(_host, _port, null, null);
                    if (!connectTask.AsyncWaitHandle.WaitOne(2000))
                    {
                        try { client.Close(); } catch { }
                        Thread.Sleep(1500);
                        continue;
                    }
                    client.EndConnect(connectTask);
                    _tcp = client;
                    _connected = true;
                    _log?.Invoke($"[IPC] Connected to UniTrans Studio at {_host}:{_port}");

                    var stream = client.GetStream();
                    var utf8 = new UTF8Encoding(false);
                    var writer = new StreamWriter(stream, utf8) { AutoFlush = true, NewLine = "\n" };
                    var reader = new StreamReader(stream, utf8);

                    // Send handshake immediately
                    if (_helloFactory != null)
                    {
                        var hello = _helloFactory();
                        if (hello != null)
                            writer.WriteLine(MiniJson.Serialize(hello));
                    }

                    // Dedicated reader thread for this connection
                    int readerFailed = 0;
                    var readerThread = new Thread(() =>
                    {
                        try
                        {
                            while (_running && _connected)
                            {
                                var line = reader.ReadLine();
                                if (line == null)
                                    break;
                                if (line.Length == 0)
                                    continue;
                                var parsed = MiniJson.DeserializeObject(line);
                                if (parsed != null)
                                    _incoming.Enqueue(parsed);
                            }
                        }
                        catch
                        {
                            // socket closed
                        }
                        finally
                        {
                            Interlocked.Exchange(ref readerFailed, 1);
                            _sendSignal.Set();
                        }
                    })
                    { IsBackground = true, Name = "UniTrans-IPC-Read" };
                    readerThread.Start();

                    // Writer pump
                    while (_running && _connected && Volatile.Read(ref readerFailed) == 0)
                    {
                        while (_outgoing.TryDequeue(out var outLine))
                        {
                            writer.WriteLine(outLine);
                        }
                        _sendSignal.WaitOne(250);
                    }
                }
                catch
                {
                    // Desktop app might not be open yet; retry quietly
                }
                finally
                {
                    _connected = false;
                    try { client?.Close(); } catch { }
                    _tcp = null;
                }

                if (_running)
                    Thread.Sleep(1800);
            }
        }

        public void Dispose()
        {
            _running = false;
            _connected = false;
            _sendSignal.Set();
            try { _tcp?.Close(); } catch { }
            _sendSignal.Dispose();
        }
    }
}
