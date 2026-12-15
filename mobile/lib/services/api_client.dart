import 'dart:convert';
import 'dart:io';
import 'package:crypto/crypto.dart';
import 'package:http/http.dart' as http;
import 'package:path_provider/path_provider.dart';
import 'package:shared_preferences/shared_preferences.dart';

class ApiClient {
  static const String defaultBaseUrl = String.fromEnvironment(
    'API_BASE',
    defaultValue: 'https://dshare-api.arghya.bond',
  );

  String baseUrl = defaultBaseUrl;
  String? token;
  String? savedEmail;
  String? savedPassword;
  bool rememberLogin = true;

  Future<void> init() async {
    final prefs = await SharedPreferences.getInstance();
    baseUrl = prefs.getString('dshare_api_url') ?? defaultBaseUrl;
    token = prefs.getString('dshare_token');
    rememberLogin = prefs.getBool('dshare_remember_login') ?? true;
    savedEmail = prefs.getString('dshare_saved_email');
    savedPassword = prefs.getString('dshare_saved_password');
  }

  Future<void> saveCredentials({
    required String email,
    required String password,
    required bool remember,
  }) async {
    rememberLogin = remember;
    final prefs = await SharedPreferences.getInstance();
    await prefs.setBool('dshare_remember_login', remember);
    if (remember) {
      savedEmail = email.trim();
      savedPassword = password;
      await prefs.setString('dshare_saved_email', savedEmail!);
      await prefs.setString('dshare_saved_password', password);
    } else {
      savedEmail = null;
      savedPassword = null;
      await prefs.remove('dshare_saved_email');
      await prefs.remove('dshare_saved_password');
    }
  }

  Future<void> setServerUrl(String url) async {
    final clean = url.trim().replaceAll(RegExp(r'/$'), '');
    if (clean.isEmpty) return;
    baseUrl = clean;
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString('dshare_api_url', clean);
  }

  Future<void> saveToken(String? jwt) async {
    token = jwt;
    final prefs = await SharedPreferences.getInstance();
    if (jwt == null || jwt.isEmpty) {
      await prefs.remove('dshare_token');
    } else {
      await prefs.setString('dshare_token', jwt);
    }
  }

  Map<String, String> authHeaders() => _headers(json: false);

  Map<String, String> _headers({bool json = true}) {
    final h = <String, String>{};
    if (json) h['Content-Type'] = 'application/json';
    if (token != null && token!.isNotEmpty) {
      h['Authorization'] = 'Bearer $token';
    }
    return h;
  }

  String get webUrl => baseUrl.replaceFirst('dshare-api.', 'cloud.');

  Future<Map<String, dynamic>> getJson(
    String path, {
    Map<String, String>? extraHeaders,
  }) async {
    final headers = _headers();
    if (extraHeaders != null) headers.addAll(extraHeaders);
    final res = await http.get(Uri.parse('$baseUrl$path'), headers: headers);
    return _decode(res);
  }

  Future<Map<String, dynamic>> postJson(
    String path,
    Map<String, dynamic> body,
  ) async {
    final res = await http.post(
      Uri.parse('$baseUrl$path'),
      headers: _headers(),
      body: jsonEncode(body),
    );
    return _decode(res);
  }

  Future<Map<String, dynamic>> patchJson(
    String path,
    Map<String, dynamic> body,
  ) async {
    final res = await http.patch(
      Uri.parse('$baseUrl$path'),
      headers: _headers(),
      body: jsonEncode(body),
    );
    return _decode(res);
  }

  Future<Map<String, dynamic>> deleteJson(String path) async {
    final res = await http.delete(Uri.parse('$baseUrl$path'), headers: _headers());
    return _decode(res);
  }

  Map<String, dynamic> _decode(http.Response res) {
    final data = res.body.isNotEmpty ? jsonDecode(res.body) : <String, dynamic>{};
    if (res.statusCode >= 400) {
      final msg = data is Map && data['error'] != null
          ? data['error'].toString()
          : 'HTTP ${res.statusCode}';
      throw Exception(msg);
    }
    if (data is Map<String, dynamic>) return data;
    return {'data': data};
  }

  Future<Map<String, dynamic>> login(String email, String password) async {
    final res = await postJson('/auth/login', {
      'email': email.trim(),
      'password': password,
    });
    await saveToken(res['token'] as String?);
    return res;
  }

  Future<Map<String, dynamic>> registerWithInvite(
    String email,
    String password,
    String inviteCode,
  ) async {
    final res = await postJson('/auth/register', {
      'email': email.trim(),
      'password': password,
      'invite_code': inviteCode.trim(),
    });
    await saveToken(res['token'] as String?);
    return res;
  }

  Future<Map<String, dynamic>> getMe() => getJson('/auth/me');

  Future<List<dynamic>> listFiles({String? parentId}) async {
    final q = parentId != null ? '?parent_id=$parentId' : '';
    final res = await getJson('/files$q');
    return (res['files'] as List<dynamic>?) ?? [];
  }

  Future<List<dynamic>> listPhotos() async {
    final res = await getJson('/files/photos');
    return (res['files'] as List<dynamic>?) ?? [];
  }

  Future<List<dynamic>> listAlbums() async {
    final res = await getJson('/share/albums');
    return (res['albums'] as List<dynamic>?) ?? [];
  }

  Future<Map<String, dynamic>> getAlbumDetail(
    String shortToken, {
    String? password,
  }) async {
    final extra = (password != null && password.isNotEmpty)
        ? {'X-Share-Password': password}
        : null;
    return getJson('/a/$shortToken', extraHeaders: extra);
  }

  Future<Map<String, dynamic>> createAlbum(
    String title,
    List<String> fileIds, {
    String? password,
  }) async {
    final body = <String, dynamic>{
      'title': title.trim(),
      'file_ids': fileIds,
    };
    if (password != null && password.isNotEmpty) {
      body['password'] = password;
    }
    return postJson('/share/album', body);
  }

  Future<void> updateAlbum(
    String id,
    String title,
    List<String> fileIds,
  ) async {
    await patchJson('/share/album/$id', {
      'title': title.trim(),
      'file_ids': fileIds,
    });
  }

  Future<void> deleteAlbum(String id) async {
    await deleteJson('/share/album/$id');
  }

  static String inferMimeType(String path) {
    final ext = path.split('.').last.toLowerCase();
    switch (ext) {
      case 'jpg':
      case 'jpeg':
        return 'image/jpeg';
      case 'png':
        return 'image/png';
      case 'webp':
        return 'image/webp';
      case 'gif':
        return 'image/gif';
      case 'heic':
      case 'heif':
        return 'image/heic';
      case 'bmp':
        return 'image/bmp';
      case 'mp4':
        return 'video/mp4';
      case 'mov':
        return 'video/quicktime';
      case 'mkv':
        return 'video/x-matroska';
      case 'webm':
        return 'video/webm';
      case 'pdf':
        return 'application/pdf';
      default:
        return 'application/octet-stream';
    }
  }

  Future<void> uploadFile(
    File file, {
    String? parentFolderId,
    String? mimeType,
  }) async {
    final stat = await file.stat();
    final totalSize = stat.size;
    if (totalSize <= 0) {
      throw Exception('Cannot upload empty file');
    }
    final resolvedMime = (mimeType != null && mimeType.isNotEmpty)
        ? mimeType
        : inferMimeType(file.path);
    final name = file.uri.pathSegments.isNotEmpty
        ? file.uri.pathSegments.last
        : 'upload.bin';

    final raf = await file.open();
    try {
      final sampleLen = totalSize < 1024 * 1024 ? totalSize : 1024 * 1024;
      final sampleBytes = await raf.read(sampleLen);
      final hash = sha256.convert(sampleBytes).toString();

      // Deduplicate before uploading if already stored
      try {
        final checkRes = await getJson('/files/check-hash/$hash');
        if (checkRes['exists'] == true) {
          return;
        }
      } catch (_) {}

      final initRes = await postJson('/files/upload-init', {
        'name': name,
        'mime_type': resolvedMime,
        'size_bytes': totalSize,
        'file_hash': hash,
        if (parentFolderId != null) 'parent_folder_id': parentFolderId,
      });

      final uploadUrl = initRes['upload_url']?.toString() ?? '';
      if (uploadUrl.isEmpty) {
        throw Exception('Missing upload_url from server');
      }

      const chunkSize = 16 * 1024 * 1024; // 16 MB streamed (256 KB aligned for Drive)
      var offset = 0;
      String? driveFileId;

      while (offset < totalSize && driveFileId == null) {
        final toRead = (offset + chunkSize) < totalSize
            ? chunkSize
            : (totalSize - offset);
        await raf.setPosition(offset);
        final chunk = await raf.read(toRead);
        final end = offset + chunk.length;

        final putRes = await http.put(
          Uri.parse(uploadUrl),
          headers: {
            'Content-Type': resolvedMime,
            'Content-Range': 'bytes $offset-${end - 1}/$totalSize',
          },
          body: chunk,
        );

        if (putRes.statusCode == 308) {
          offset = end;
          continue;
        }
        if (putRes.statusCode == 200 || putRes.statusCode == 201) {
          final driveJson = jsonDecode(putRes.body) as Map<String, dynamic>;
          driveFileId = driveJson['id']?.toString();
          break;
        }
        throw Exception('Drive upload failed (${putRes.statusCode}): ${putRes.body}');
      }

      if (driveFileId == null || driveFileId.isEmpty) {
        throw Exception('Missing Drive file ID after upload');
      }

      final isPhoto =
          resolvedMime.startsWith('image/') || resolvedMime.startsWith('video/');

      await postJson('/files/upload-complete', {
        'name': name,
        'mime_type': resolvedMime,
        'file_hash': hash,
        'drive_file_id': driveFileId,
        'is_photo': isPhoto,
        'taken_at': stat.modified.toUtc().toIso8601String(),
        if (parentFolderId != null) 'parent_folder_id': parentFolderId,
      });
    } finally {
      await raf.close();
    }
  }

  Future<void> copyFile(String id, {String? parentFolderId}) async {
    await postJson('/files/$id/copy', {
      if (parentFolderId != null) 'parent_folder_id': parentFolderId,
    });
  }

  String streamUrl(String fileId) => '$baseUrl/files/$fileId/stream';

  String thumbUrl(String fileId) => '$baseUrl/files/$fileId/thumbnail';

  Future<String> getMediaToken(String fileId) async {
    final res = await postJson('/files/$fileId/media-token', {});
    return (res['token'] ?? '').toString();
  }

  Future<File> downloadToTemp(
    String fileId,
    String filename, {
    bool persistentCache = false,
  }) async {
    final baseDir = await getTemporaryDirectory();
    final safeName = filename.replaceAll(RegExp(r'[^a-zA-Z0-9._-]'), '_');
    final cacheDir = persistentCache
        ? Directory('${baseDir.path}/dshare_media_cache')
        : baseDir;
    if (persistentCache && !await cacheDir.exists()) {
      await cacheDir.create(recursive: true);
    }
    final outFile = File(
      persistentCache ? '${cacheDir.path}/${fileId}_$safeName' : '${cacheDir.path}/$safeName',
    );
    if (persistentCache && await outFile.exists() && await outFile.length() > 0) {
      return outFile;
    }
    final res = await http.get(
      Uri.parse('$baseUrl/files/$fileId/stream'),
      headers: _headers(json: false),
    );
    if (res.statusCode >= 400) {
      throw Exception('Download failed (${res.statusCode})');
    }
    await outFile.writeAsBytes(res.bodyBytes);
    return outFile;
  }
}

String formatBytes(num bytes) {
  if (bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  var v = bytes.toDouble();
  var idx = 0;
  while (v >= 1024 && idx < units.length - 1) {
    v /= 1024;
    idx++;
  }
  return '${v.toStringAsFixed(idx == 0 ? 0 : 1)} ${units[idx]}';
}

class SubscriptionSummary {
  final String label;
  final String subtitle;
  final String headerText;
  final bool isLifetime;
  final bool isSuspended;
  final int? daysLeft;

  const SubscriptionSummary({
    required this.label,
    required this.subtitle,
    required this.headerText,
    required this.isLifetime,
    required this.isSuspended,
    required this.daysLeft,
  });

  factory SubscriptionSummary.fromUser(Map<String, dynamic> user) {
    final role = (user['role'] ?? 'user').toString();
    final status = (user['billing_status'] ?? 'free').toString();
    final nextRaw = user['next_payment_at']?.toString();
    final nextDt = nextRaw != null && nextRaw.isNotEmpty
        ? DateTime.tryParse(nextRaw)?.toLocal()
        : null;

    final isLifetime =
        role == 'admin' || status == 'exempt' || (status == 'free' && nextDt == null);
    if (isLifetime) {
      return const SubscriptionSummary(
        label: 'LIFETIME FREE',
        subtitle: 'No expiry · Lifetime access',
        headerText: 'Lifetime Free',
        isLifetime: true,
        isSuspended: false,
        daysLeft: null,
      );
    }

    if (status == 'suspended_unpaid') {
      return const SubscriptionSummary(
        label: 'SUSPENDED',
        subtitle: 'Payment overdue — Renew to unlock',
        headerText: 'Expired · Renew',
        isLifetime: false,
        isSuspended: true,
        daysLeft: 0,
      );
    }

    if (nextDt != null) {
      final diffHours = nextDt.difference(DateTime.now()).inHours;
      final daysLeft = diffHours <= 0 ? 0 : (diffHours / 24).ceil();
      final dd = nextDt.day.toString().padLeft(2, '0');
      final mm = nextDt.month.toString().padLeft(2, '0');
      final yyyy = nextDt.year.toString();
      final dateStr = '$dd/$mm/$yyyy';
      final label = status == 'free' ? 'TIMED ACCESS' : 'ACTIVE';
      return SubscriptionSummary(
        label: label,
        subtitle: 'Next payment: $dateStr (${daysLeft}d left)',
        headerText: 'Next Pay: $dateStr (${daysLeft}d left)',
        isLifetime: false,
        isSuspended: false,
        daysLeft: daysLeft,
      );
    }

    return SubscriptionSummary(
      label: status.toUpperCase(),
      subtitle: 'Active',
      headerText: 'Active',
      isLifetime: false,
      isSuspended: false,
      daysLeft: null,
    );
  }
}
