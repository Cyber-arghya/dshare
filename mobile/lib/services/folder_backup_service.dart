import 'dart:async';
import 'dart:collection';
import 'dart:io';
import 'package:http/http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';
import 'api_client.dart';

class BackupController {
  bool paused = false;
  bool cancelled = false;

  void pause() => paused = true;
  void resume() => paused = false;
  void cancel() {
    cancelled = true;
    paused = false;
  }
}

class FolderBackupProgress {
  final int total;
  final int done;
  final int skipped;
  final int failed;
  final String currentFile;
  final bool waitingNetwork;
  final bool paused;
  final bool cancelled;

  const FolderBackupProgress({
    required this.total,
    required this.done,
    required this.skipped,
    required this.failed,
    required this.currentFile,
    this.waitingNetwork = false,
    this.paused = false,
    this.cancelled = false,
  });
}

class FolderBackupService {
  static const _kFolders = 'dshare_backup_folders';
  static const _kAutoEnabled = 'dshare_auto_backup_enabled';
  static const _kSyncedKeys = 'dshare_backup_synced_keys';
  static const int _concurrency = 3;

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

  static bool isNetworkError(Object err) {
    if (err is SocketException ||
        err is HandshakeException ||
        err is HttpException ||
        err is http.ClientException ||
        err is TimeoutException) {
      return true;
    }
    final msg = err.toString().toLowerCase();
    return msg.contains('socketexception') ||
        msg.contains('failed host lookup') ||
        msg.contains('connection') ||
        msg.contains('network') ||
        msg.contains('timed out') ||
        msg.contains('(502)') ||
        msg.contains('(503)') ||
        msg.contains('(504)');
  }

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

  Future<void> _saveSyncedKeys(SharedPreferences prefs, Set<String> synced) async {
    final trimmed = synced.length > 8000
        ? synced.skip(synced.length - 8000).toList()
        : synced.toList();
    await prefs.setStringList(_kSyncedKeys, trimmed);
  }

  Future<FolderBackupProgress> syncSelectedFolders(
    ApiClient api, {
    BackupController? controller,
    void Function(FolderBackupProgress)? onProgress,
  }) async {
    final ctrl = controller ?? BackupController();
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
      try {
        await for (final entity in dir.list(recursive: false, followLinks: false)) {
          if (entity is! File) continue;
          final ext = entity.path.split('.').last.toLowerCase();
          if (!_mediaExts.contains(ext)) continue;
          candidates.add(entity);
        }
      } catch (_) {}
    }

    final queue = Queue<File>.from(candidates);
    var done = 0;
    var skipped = 0;
    var failed = 0;
    var activeName = '';
    var waitingNet = false;
    var unsavedCount = 0;

    void emit() {
      onProgress?.call(FolderBackupProgress(
        total: candidates.length,
        done: done,
        skipped: skipped,
        failed: failed,
        currentFile: activeName,
        waitingNetwork: waitingNet,
        paused: ctrl.paused,
        cancelled: ctrl.cancelled,
      ));
    }

    Future<void> waitWhilePausedOrOffline() async {
      while ((ctrl.paused || waitingNet) && !ctrl.cancelled) {
        emit();
        await Future<void>.delayed(const Duration(seconds: 2));
        if (waitingNet && !ctrl.paused && !ctrl.cancelled) {
          // Probe server reachability before resuming all workers
          try {
            await api.getMe().timeout(const Duration(seconds: 5));
            waitingNet = false;
            emit();
          } catch (_) {
            await Future<void>.delayed(const Duration(seconds: 3));
          }
        }
      }
    }

    Future<void> worker() async {
      while (!ctrl.cancelled) {
        await waitWhilePausedOrOffline();
        if (ctrl.cancelled || queue.isEmpty) return;

        final file = queue.removeFirst();
        final stat = await file.stat();
        final key = '${file.path}|${stat.size}|${stat.modified.millisecondsSinceEpoch}';
        final name = file.uri.pathSegments.isNotEmpty ? file.uri.pathSegments.last : file.path;

        if (synced.contains(key)) {
          skipped++;
          emit();
          continue;
        }

        activeName = name;
        emit();

        var uploaded = false;
        while (!uploaded && !ctrl.cancelled) {
          await waitWhilePausedOrOffline();
          if (ctrl.cancelled) {
            queue.addFirst(file);
            return;
          }
          try {
            await api.uploadFile(
              file,
              mimeType: ApiClient.inferMimeType(file.path),
            );
            synced.add(key);
            done++;
            unsavedCount++;
            uploaded = true;
            if (unsavedCount >= 5) {
              unsavedCount = 0;
              await _saveSyncedKeys(prefs, synced);
            }
            emit();
          } catch (e) {
            if (isNetworkError(e)) {
              waitingNet = true;
              emit();
            } else {
              failed++;
              break;
            }
          }
        }
      }
    }

    final workerCount = candidates.length < _concurrency ? candidates.length : _concurrency;
    if (workerCount > 0) {
      await Future.wait(List.generate(workerCount, (_) => worker()));
    }
    await _saveSyncedKeys(prefs, synced);

    final finalState = FolderBackupProgress(
      total: candidates.length,
      done: done,
      skipped: skipped,
      failed: failed,
      currentFile: '',
      waitingNetwork: false,
      paused: ctrl.paused,
      cancelled: ctrl.cancelled,
    );
    onProgress?.call(finalState);
    return finalState;
  }
}
