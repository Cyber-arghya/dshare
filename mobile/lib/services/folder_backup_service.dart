import 'dart:io';
import 'package:shared_preferences/shared_preferences.dart';
import 'api_client.dart';

class FolderBackupProgress {
  final int total;
  final int done;
  final int skipped;
  final int failed;
  final String currentFile;

  const FolderBackupProgress({
    required this.total,
    required this.done,
    required this.skipped,
    required this.failed,
    required this.currentFile,
  });
}

class FolderBackupService {
  static const _kFolders = 'dshare_backup_folders';
  static const _kAutoEnabled = 'dshare_auto_backup_enabled';
  static const _kSyncedKeys = 'dshare_backup_synced_keys';

  static const Set<String> _mediaExts = {
    'jpg', 'jpeg', 'png', 'webp', 'heic', 'heif', 'gif', 'bmp',
    'mp4', 'mov', 'mkv', 'webm', '3gp',
  };

  static const List<String> commonAndroidFolders = [
    '/storage/emulated/0/DCIM/Camera',
    '/storage/emulated/0/Pictures/Screenshots',
    '/storage/emulated/0/Pictures',
    '/storage/emulated/0/Download',
    '/storage/emulated/0/Android/media/com.whatsapp/WhatsApp/Media/WhatsApp Images',
  ];

  Future<List<String>> getSelectedFolders() async {
    final prefs = await SharedPreferences.getInstance();
    return prefs.getStringList(_kFolders) ?? <String>[];
  }

  Future<void> setSelectedFolders(List<String> folders) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setStringList(_kFolders, folders.toSet().toList());
  }

  Future<bool> isAutoBackupEnabled() async {
    final prefs = await SharedPreferences.getInstance();
    return prefs.getBool(_kAutoEnabled) ?? false;
  }

  Future<void> setAutoBackupEnabled(bool enabled) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setBool(_kAutoEnabled, enabled);
  }

  Future<FolderBackupProgress> syncSelectedFolders(
    ApiClient api, {
    void Function(FolderBackupProgress)? onProgress,
  }) async {
    final folders = await getSelectedFolders();
    if (folders.isEmpty) {
      return const FolderBackupProgress(
        total: 0,
        done: 0,
        skipped: 0,
        failed: 0,
        currentFile: '',
      );
    }

    final prefs = await SharedPreferences.getInstance();
    final synced = (prefs.getStringList(_kSyncedKeys) ?? <String>[]).toSet();

    final candidates = <File>[];
    for (final folderPath in folders) {
      final dir = Directory(folderPath);
      if (!await dir.exists()) continue;
      await for (final entity in dir.list(recursive: false, followLinks: false)) {
        if (entity is! File) continue;
        final ext = entity.path.split('.').last.toLowerCase();
        if (!_mediaExts.contains(ext)) continue;
        candidates.add(entity);
      }
    }

    var done = 0;
    var skipped = 0;
    var failed = 0;

    for (var i = 0; i < candidates.length; i++) {
      final file = candidates[i];
      final stat = await file.stat();
      final key = '${file.path}|${stat.size}|${stat.modified.millisecondsSinceEpoch}';
      final name = file.uri.pathSegments.isNotEmpty ? file.uri.pathSegments.last : file.path;

      onProgress?.call(FolderBackupProgress(
        total: candidates.length,
        done: done,
        skipped: skipped,
        failed: failed,
        currentFile: name,
      ));

      if (synced.contains(key)) {
        skipped++;
        continue;
      }

      try {
        await api.uploadFile(
          file,
          mimeType: ApiClient.inferMimeType(file.path),
        );
        synced.add(key);
        done++;
      } catch (_) {
        failed++;
      }
    }

    // Keep synced cache bounded to avoid SharedPreferences bloat
    final trimmed = synced.length > 5000
        ? synced.skip(synced.length - 5000).toList()
        : synced.toList();
    await prefs.setStringList(_kSyncedKeys, trimmed);

    final finalState = FolderBackupProgress(
      total: candidates.length,
      done: done,
      skipped: skipped,
      failed: failed,
      currentFile: '',
    );
    onProgress?.call(finalState);
    return finalState;
  }
}
