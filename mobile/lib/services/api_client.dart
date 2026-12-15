import 'dart:convert';
import 'dart:io';
import 'package:crypto/crypto.dart';
import 'package:http/http.dart' as http;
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

  Map<String, String> _headers({bool json = true}) {
    final h = <String, String>{};
    if (json) h['Content-Type'] = 'application/json';
    if (token != null && token!.isNotEmpty) {
      h['Authorization'] = 'Bearer $token';
    }
    return h;
  }

  Future<Map<String, dynamic>> getJson(String path) async {
    final res = await http.get(Uri.parse('$baseUrl$path'), headers: _headers());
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

  Future<void> uploadFile(
    File file, {
    String? parentFolderId,
    String mimeType = 'application/octet-stream',
  }) async {
    final bytes = await file.readAsBytes();
    final hash = sha256.convert(bytes).toString();
    final name = file.uri.pathSegments.isNotEmpty
        ? file.uri.pathSegments.last
        : 'upload.bin';

    final initRes = await postJson('/files/upload-init', {
      'name': name,
      'mime_type': mimeType,
      'size_bytes': bytes.length,
      'file_hash': hash,
      if (parentFolderId != null) 'parent_folder_id': parentFolderId,
    });

    if (initRes['deduplicated'] == true) {
      return;
    }

    final uploadUrl = initRes['upload_url'] as String;
    final putRes = await http.put(
      Uri.parse(uploadUrl),
      headers: {'Content-Type': mimeType},
      body: bytes,
    );
    if (putRes.statusCode >= 400) {
      throw Exception('Drive upload failed (${putRes.statusCode})');
    }
    final driveJson = jsonDecode(putRes.body) as Map<String, dynamic>;
    final driveFileId = driveJson['id'] as String;

    await postJson('/files/upload-complete', {
      'name': name,
      'mime_type': mimeType,
      'size_bytes': bytes.length,
      'file_hash': hash,
      'drive_file_id': driveFileId,
      if (parentFolderId != null) 'parent_folder_id': parentFolderId,
    });
  }

  String streamUrl(String fileId) =>
      '$baseUrl/files/$fileId/stream?token=${Uri.encodeComponent(token ?? '')}';

  String thumbUrl(String fileId) =>
      '$baseUrl/files/$fileId/thumbnail?token=${Uri.encodeComponent(token ?? '')}';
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
