namespace KanKan.API.Domain.Mirror;

/// <summary>
/// Conversions between WGS-84 (GPS, OpenStreetMap, everything this app stores) and GCJ-02
/// ("Mars coordinates", what AMap/QQ/Tencent serve inside mainland China). The offset is a few
/// hundred metres in cities, so mixing the two puts a pin on the wrong street.
/// </summary>
public static class CoordConv
{
    private const double A = 6378245.0;            // Krasovsky 1940 semi-major axis, per the GCJ-02 definition
    private const double EE = 0.00669342162296594323;
    private const double Pi = Math.PI;
    private const double XPi = Pi * 3000.0 / 180.0;

    /// <summary>True inside the bounding box the algorithm applies to; outside it GCJ-02 == WGS-84.</summary>
    public static bool OutOfChina(double lat, double lng) =>
        lng < 72.004 || lng > 137.8347 || lat < 0.8293 || lat > 55.8271;

    public static (double Lat, double Lng) Wgs84ToGcj02(double lat, double lng)
    {
        if (OutOfChina(lat, lng)) return (lat, lng);
        var dLat = TransformLat(lng - 105.0, lat - 35.0);
        var dLng = TransformLng(lng - 105.0, lat - 35.0);
        var radLat = lat / 180.0 * Pi;
        var magic = Math.Sin(radLat);
        magic = 1 - EE * magic * magic;
        var sqrtMagic = Math.Sqrt(magic);
        dLat = (dLat * 180.0) / ((A * (1 - EE)) / (magic * sqrtMagic) * Pi);
        dLng = (dLng * 180.0) / (A / sqrtMagic * Math.Cos(radLat) * Pi);
        return (lat + dLat, lng + dLng);
    }

    /// <summary>
    /// Inverse by iteration: forward conversion has no closed form. Five rounds converge to well
    /// under a millimetre, far below the 6 decimals (<see cref="GeoCell.Round"/>) we store.
    /// </summary>
    public static (double Lat, double Lng) Gcj02ToWgs84(double gcjLat, double gcjLng)
    {
        if (OutOfChina(gcjLat, gcjLng)) return (gcjLat, gcjLng);
        var lat = gcjLat;
        var lng = gcjLng;
        for (var i = 0; i < 5; i++)
        {
            var (fLat, fLng) = Wgs84ToGcj02(lat, lng);
            lat -= fLat - gcjLat;
            lng -= fLng - gcjLng;
        }
        return (lat, lng);
    }

    private static double TransformLat(double x, double y)
    {
        var ret = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.Sqrt(Math.Abs(x));
        ret += (20.0 * Math.Sin(6.0 * x * Pi) + 20.0 * Math.Sin(2.0 * x * Pi)) * 2.0 / 3.0;
        ret += (20.0 * Math.Sin(y * Pi) + 40.0 * Math.Sin(y / 3.0 * Pi)) * 2.0 / 3.0;
        ret += (160.0 * Math.Sin(y / 12.0 * Pi) + 320 * Math.Sin(y * Pi / 30.0)) * 2.0 / 3.0;
        return ret;
    }

    private static double TransformLng(double x, double y)
    {
        var ret = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.Sqrt(Math.Abs(x));
        ret += (20.0 * Math.Sin(6.0 * x * Pi) + 20.0 * Math.Sin(2.0 * x * Pi)) * 2.0 / 3.0;
        ret += (20.0 * Math.Sin(x * Pi) + 40.0 * Math.Sin(x / 3.0 * Pi)) * 2.0 / 3.0;
        ret += (150.0 * Math.Sin(x / 12.0 * Pi) + 300.0 * Math.Sin(x / 30.0 * Pi)) * 2.0 / 3.0;
        return ret;
    }
}