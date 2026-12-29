// The map tool writes roads as longitude/latitude. This turns them back into game metres
// (Lambert conformal conic with the constants from the game's def/climate.sii).
static class Projection
{
    const double R = 6_370_997, Rad = Math.PI / 180, Degree = R * Rad;
    static readonly double N = Math.Log(Math.Cos(33 * Rad) / Math.Cos(45 * Rad)) / Math.Log(T(45) / T(33));
    static readonly double F = Math.Cos(33 * Rad) * Math.Pow(T(33), N) / N;
    static readonly double Rho0 = R * F / Math.Pow(T(39), N);
    static double T(double lat) => Math.Tan(Math.PI / 4 + lat * Rad / 2);

    public static MapData.Pt ToGame(double lon, double lat)
    {
        var rho = R * F / Math.Pow(T(lat), N);
        var theta = N * (lon + 96) * Rad;
        double x = rho * Math.Sin(theta), y = Rho0 - rho * Math.Cos(theta);
        return new((float)(x / 0.000176689948 / Degree), (float)(y / -0.00017706234 / Degree));
    }
}
