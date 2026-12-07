using System.Security.Cryptography;
using System.Text;

namespace Margent;

internal static class AppPaths
{
    public static string DataFolder
    {
        get
        {
#if DEBUG
            if (Environment.GetEnvironmentVariable("MARGENT_DATA_FOLDER") is { } folder
                && Path.IsPathFullyQualified(folder))
            {
                return Path.TrimEndingDirectorySeparator(Path.GetFullPath(folder));
            }
#endif
            return Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Margent");
        }
    }

    public static string InstanceKey(string dataFolder) =>
        "Margent-" + Convert.ToHexString(SHA256.HashData(
            Encoding.UTF8.GetBytes(dataFolder.ToUpperInvariant())));
}
