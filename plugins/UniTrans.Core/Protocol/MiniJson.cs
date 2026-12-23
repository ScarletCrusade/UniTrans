using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Text;

namespace UniTrans.Core.Protocol
{
    /// <summary>
    /// Zero-dependency RFC 8259 JSON parser and serializer designed for Unity Mono (.NET 3.5/4.x)
    /// and IL2CPP (.NET 6) without conflicting with any game-bundled Newtonsoft.Json versions.
    /// </summary>
    public static class MiniJson
    {
        public static object Deserialize(string json)
        {
            if (string.IsNullOrEmpty(json))
                return null;
            return Parser.Parse(json);
        }

        public static Dictionary<string, object> DeserializeObject(string json)
        {
            return Deserialize(json) as Dictionary<string, object>;
        }

        public static string Serialize(object obj)
        {
            return Serializer.Serialize(obj);
        }

        public static string GetString(this Dictionary<string, object> dict, string key, string fallback = "")
        {
            if (dict == null || !dict.TryGetValue(key, out var val) || val == null)
                return fallback;
            return Convert.ToString(val, CultureInfo.InvariantCulture) ?? fallback;
        }

        public static int GetInt(this Dictionary<string, object> dict, string key, int fallback = 0)
        {
            if (dict == null || !dict.TryGetValue(key, out var val) || val == null)
                return fallback;
            try { return Convert.ToInt32(val, CultureInfo.InvariantCulture); }
            catch { return fallback; }
        }

        public static double GetDouble(this Dictionary<string, object> dict, string key, double fallback = 0d)
        {
            if (dict == null || !dict.TryGetValue(key, out var val) || val == null)
                return fallback;
            try { return Convert.ToDouble(val, CultureInfo.InvariantCulture); }
            catch { return fallback; }
        }

        public static bool GetBool(this Dictionary<string, object> dict, string key, bool fallback = false)
        {
            if (dict == null || !dict.TryGetValue(key, out var val) || val == null)
                return fallback;
            if (val is bool b) return b;
            if (bool.TryParse(Convert.ToString(val, CultureInfo.InvariantCulture), out var parsed))
                return parsed;
            return fallback;
        }

        public static Dictionary<string, object> GetDict(this Dictionary<string, object> dict, string key)
        {
            if (dict != null && dict.TryGetValue(key, out var val))
                return val as Dictionary<string, object>;
            return null;
        }

        public static List<object> GetList(this Dictionary<string, object> dict, string key)
        {
            if (dict != null && dict.TryGetValue(key, out var val))
                return val as List<object>;
            return null;
        }

        private sealed class Parser : IDisposable
        {
            private const string WordBreak = "{}[],:\"";
            private StringReader _json;

            private Parser(string jsonString)
            {
                _json = new StringReader(jsonString);
            }

            public static object Parse(string jsonString)
            {
                using (var instance = new Parser(jsonString))
                {
                    return instance.ParseValue();
                }
            }

            public void Dispose()
            {
                _json?.Dispose();
                _json = null;
            }

            private enum Token
            {
                None,
                CurlyOpen,
                CurlyClose,
                SquaredOpen,
                SquaredClose,
                Colon,
                Comma,
                String,
                Number,
                True,
                False,
                Null
            }

            private Dictionary<string, object> ParseObject()
            {
                var table = new Dictionary<string, object>(StringComparer.Ordinal);
                _json.Read(); // '{'

                while (true)
                {
                    switch (NextToken)
                    {
                        case Token.None:
                            return null;
                        case Token.Comma:
                            continue;
                        case Token.CurlyClose:
                            return table;
                        default:
                            var name = ParseString();
                            if (name == null) return null;
                            if (NextToken != Token.Colon) return null;
                            _json.Read(); // ':'
                            table[name] = ParseValue();
                            break;
                    }
                }
            }

            private List<object> ParseArray()
            {
                var array = new List<object>();
                _json.Read(); // '['

                var parsing = true;
                while (parsing)
                {
                    var nextToken = NextToken;
                    switch (nextToken)
                    {
                        case Token.None:
                            return null;
                        case Token.Comma:
                            continue;
                        case Token.SquaredClose:
                            parsing = false;
                            break;
                        default:
                            var value = ParseByToken(nextToken);
                            array.Add(value);
                            break;
                    }
                }

                return array;
            }

            private object ParseValue()
            {
                return ParseByToken(NextToken);
            }

            private object ParseByToken(Token token)
            {
                switch (token)
                {
                    case Token.String: return ParseString();
                    case Token.Number: return ParseNumber();
                    case Token.CurlyOpen: return ParseObject();
                    case Token.SquaredOpen: return ParseArray();
                    case Token.True: return true;
                    case Token.False: return false;
                    case Token.Null: return null;
                    default: return null;
                }
            }

            private string ParseString()
            {
                var s = new StringBuilder();
                _json.Read(); // opening quote

                var parsing = true;
                while (parsing)
                {
                    if (_json.Peek() == -1)
                        break;

                    var c = NextChar;
                    switch (c)
                    {
                        case '"':
                            parsing = false;
                            break;
                        case '\\':
                            if (_json.Peek() == -1)
                            {
                                parsing = false;
                                break;
                            }
                            c = NextChar;
                            switch (c)
                            {
                                case '"':
                                case '\\':
                                case '/':
                                    s.Append(c);
                                    break;
                                case 'b':
                                    s.Append('\b');
                                    break;
                                case 'f':
                                    s.Append('\f');
                                    break;
                                case 'n':
                                    s.Append('\n');
                                    break;
                                case 'r':
                                    s.Append('\r');
                                    break;
                                case 't':
                                    s.Append('\t');
                                    break;
                                case 'u':
                                    var hex = new char[4];
                                    for (int i = 0; i < 4; i++)
                                        hex[i] = NextChar;
                                    s.Append((char)Convert.ToInt32(new string(hex), 16));
                                    break;
                            }
                            break;
                        default:
                            s.Append(c);
                            break;
                    }
                }

                return s.ToString();
            }

            private object ParseNumber()
            {
                var number = NextWord;
                if (number.IndexOf('.') == -1 && number.IndexOf('e') == -1 && number.IndexOf('E') == -1)
                {
                    if (long.TryParse(number, NumberStyles.Integer, CultureInfo.InvariantCulture, out var parsedInt))
                        return parsedInt;
                }

                if (double.TryParse(number, NumberStyles.Float, CultureInfo.InvariantCulture, out var parsedDouble))
                    return parsedDouble;

                return 0d;
            }

            private void EatWhitespace()
            {
                while (_json.Peek() != -1 && char.IsWhiteSpace(PeekChar))
                    _json.Read();
            }

            private char PeekChar => Convert.ToChar(_json.Peek());
            private char NextChar => Convert.ToChar(_json.Read());

            private string NextWord
            {
                get
                {
                    var word = new StringBuilder();
                    while (_json.Peek() != -1 && !IsWordBreak(PeekChar))
                    {
                        word.Append(NextChar);
                    }
                    return word.ToString();
                }
            }

            private static bool IsWordBreak(char c)
            {
                return char.IsWhiteSpace(c) || WordBreak.IndexOf(c) != -1;
            }

            private Token NextToken
            {
                get
                {
                    EatWhitespace();
                    if (_json.Peek() == -1) return Token.None;

                    switch (PeekChar)
                    {
                        case '{': return Token.CurlyOpen;
                        case '}': _json.Read(); return Token.CurlyClose;
                        case '[': return Token.SquaredOpen;
                        case ']': _json.Read(); return Token.SquaredClose;
                        case ',': _json.Read(); return Token.Comma;
                        case '"': return Token.String;
                        case ':': return Token.Colon;
                        case '0':
                        case '1':
                        case '2':
                        case '3':
                        case '4':
                        case '5':
                        case '6':
                        case '7':
                        case '8':
                        case '9':
                        case '-':
                            return Token.Number;
                    }

                    switch (NextWord)
                    {
                        case "false": return Token.False;
                        case "true": return Token.True;
                        case "null": return Token.Null;
                    }

                    return Token.None;
                }
            }
        }

        private sealed class Serializer
        {
            private readonly StringBuilder _builder = new StringBuilder(256);

            public static string Serialize(object obj)
            {
                var instance = new Serializer();
                instance.SerializeValue(obj);
                return instance._builder.ToString();
            }

            private void SerializeValue(object value)
            {
                if (value == null)
                {
                    _builder.Append("null");
                }
                else if (value is string str)
                {
                    SerializeString(str);
                }
                else if (value is bool b)
                {
                    _builder.Append(b ? "true" : "false");
                }
                else if (value is IDictionary dict)
                {
                    SerializeObject(dict);
                }
                else if (value is IList list)
                {
                    SerializeArray(list);
                }
                else if (value is char c)
                {
                    SerializeString(c.ToString());
                }
                else
                {
                    SerializeOther(value);
                }
            }

            private void SerializeObject(IDictionary obj)
            {
                var first = true;
                _builder.Append('{');
                foreach (var e in obj.Keys)
                {
                    if (!first) _builder.Append(',');
                    SerializeString(e?.ToString() ?? string.Empty);
                    _builder.Append(':');
                    SerializeValue(obj[e]);
                    first = false;
                }
                _builder.Append('}');
            }

            private void SerializeArray(IList array)
            {
                _builder.Append('[');
                var first = true;
                for (int i = 0; i < array.Count; i++)
                {
                    if (!first) _builder.Append(',');
                    SerializeValue(array[i]);
                    first = false;
                }
                _builder.Append(']');
            }

            private void SerializeString(string str)
            {
                _builder.Append('"');
                for (int i = 0; i < str.Length; i++)
                {
                    var c = str[i];
                    switch (c)
                    {
                        case '"': _builder.Append("\\\""); break;
                        case '\\': _builder.Append("\\\\"); break;
                        case '\b': _builder.Append("\\b"); break;
                        case '\f': _builder.Append("\\f"); break;
                        case '\n': _builder.Append("\\n"); break;
                        case '\r': _builder.Append("\\r"); break;
                        case '\t': _builder.Append("\\t"); break;
                        default:
                            if (c < 0x20)
                            {
                                _builder.Append("\\u");
                                _builder.Append(((int)c).ToString("x4", CultureInfo.InvariantCulture));
                            }
                            else
                            {
                                _builder.Append(c);
                            }
                            break;
                    }
                }
                _builder.Append('"');
            }

            private void SerializeOther(object value)
            {
                if (value is float f)
                {
                    if (float.IsNaN(f) || float.IsInfinity(f))
                        _builder.Append("0");
                    else
                        _builder.Append(f.ToString("R", CultureInfo.InvariantCulture));
                }
                else if (value is double d)
                {
                    if (double.IsNaN(d) || double.IsInfinity(d))
                        _builder.Append("0");
                    else
                        _builder.Append(d.ToString("R", CultureInfo.InvariantCulture));
                }
                else if (value is int || value is uint || value is long || value is ulong
                      || value is sbyte || value is byte || value is short || value is ushort
                      || value is decimal)
                {
                    _builder.Append(Convert.ToString(value, CultureInfo.InvariantCulture));
                }
                else if (value is Enum)
                {
                    SerializeString(value.ToString());
                }
                else
                {
                    SerializeString(value.ToString());
                }
            }
        }
    }
}
