import 'dart:convert';
import 'dart:io';
import 'package:http/http.dart' as http;
import 'package:open_filex/open_filex.dart';
import 'package:package_info_plus/package_info_plus.dart';
import 'package:path_provider/path_provider.dart';

class AppUpdateInfo {
  final String currentVersion;
  final String latestVersion;
  final String apkUrl;
  final String releaseNotes;

  const AppUpdateInfo({
    required this.currentVersion,
    required this.latestVersion,
    required this.apkUrl,
    required this.releaseNotes,
  });
}

class UpdateService {
  static const String _latestReleaseUrl =
      'https://api.github.com/repos/Cyber-arghya/dshare/releases/latest';

  Future<String> getCurrentVersion() async {
    final info = await PackageInfo.fromPlatform();
    return info.version;
  }

  Future<AppUpdateInfo?> checkForUpdate() async {
    final info = await PackageInfo.fromPlatform();
    final current = info.version;

    final res = await http.get(
      Uri.parse(_latestReleaseUrl),
      headers: {'Accept': 'application/vnd.github+json'},
    );
    if (res.statusCode != 200) return null;

    final data = jsonDecode(res.body) as Map<String, dynamic>;
    final rawTag = (data['tag_name'] ?? '').toString().trim();
    final latest = rawTag.replaceFirst(RegExp(r'^[vV]'), '');
    if (latest.isEmpty || !_isNewerVersion(latest, current)) {
      return null;
    }

    final assets = (data['assets'] as List<dynamic>?) ?? [];
    String? apkUrl;
    for (final a in assets) {
      if (a is Map<String, dynamic>) {
        final name = (a['name'] ?? '').toString().toLowerCase();
        if (name.endsWith('.apk')) {
          apkUrl = a['browser_download_url']?.toString();
          break;
        }
      }
    }
    if (apkUrl == null || apkUrl.isEmpty) return null;

    return AppUpdateInfo(
      currentVersion: current,
      latestVersion: latest,
      apkUrl: apkUrl,
      releaseNotes: (data['body'] ?? 'New Dshare Mobile release available.').toString(),
    );
  }

  Future<void> downloadAndInstallApk(
    String apkUrl, {
    void Function(double progress)? onProgress,
  }) async {
    final client = http.Client();
    try {
      final req = http.Request('GET', Uri.parse(apkUrl));
      final streamed = await client.send(req);
      if (streamed.statusCode >= 400) {
        throw Exception('APK download failed (${streamed.statusCode})');
      }

      final total = streamed.contentLength ?? 0;
      var received = 0;
      final dir = await getTemporaryDirectory();
      final outFile = File('${dir.path}/dshare-update.apk');
      final sink = outFile.openWrite();

      await for (final chunk in streamed.stream) {
        sink.add(chunk);
        received += chunk.length;
        if (total > 0) {
          onProgress?.call((received / total).clamp(0.0, 1.0));
        }
      }
      await sink.flush();
      await sink.close();

      final result = await OpenFilex.open(
        outFile.path,
        type: 'application/vnd.android.package-archive',
      );
      if (result.type != ResultType.done) {
        throw Exception('Could not open APK installer: ${result.message}');
      }
    } finally {
      client.close();
    }
  }

  static bool _isNewerVersion(String latest, String current) {
    List<int> parse(String v) => v
        .split('+')
        .first
        .split('.')
        .map((p) => int.tryParse(p.replaceAll(RegExp(r'[^0-9]'), '')) ?? 0)
        .toList();
    final a = parse(latest);
    final b = parse(current);
    final len = a.length > b.length ? a.length : b.length;
    for (var i = 0; i < len; i++) {
      final av = i < a.length ? a[i] : 0;
      final bv = i < b.length ? b[i] : 0;
      if (av > bv) return true;
      if (av < bv) return false;
    }
    return false;
  }
}
