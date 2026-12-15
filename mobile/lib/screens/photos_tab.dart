import 'dart:io';
import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';
import 'package:permission_handler/permission_handler.dart';
import '../services/api_client.dart';
import '../services/folder_backup_service.dart';
import '../widgets/file_actions.dart';
import 'full_screen_gallery.dart';

class PhotosTab extends StatefulWidget {
  final ApiClient api;
  final VoidCallback onProfileChanged;

  const PhotosTab({
    super.key,
    required this.api,
    required this.onProfileChanged,
  });

  @override
  State<PhotosTab> createState() => _PhotosTabState();
}

class _PhotosTabState extends State<PhotosTab> {
  final _backupService = FolderBackupService();
  BackupController? _backupCtrl;
  List<dynamic> _photos = [];
  final Set<String> _selectedIds = {};
  List<String> _selectedFolders = [];
  bool _autoBackupEnabled = false;
  bool _loading = true;
  bool _backingUp = false;
  bool _isPaused = false;
  bool _waitingNet = false;
  bool _isErrorMsg = false;
  String? _statusMsg;

  @override
  void initState() {
    super.initState();
    _initAndLoad();
  }

  Future<void> _initAndLoad() async {
    _selectedFolders = await _backupService.getSelectedFolders();
    _autoBackupEnabled = await _backupService.isAutoBackupEnabled();
    await _load();
    if (_autoBackupEnabled && _selectedFolders.isNotEmpty && mounted) {
      await _syncSelectedFolders(silentIfEmpty: true);
    }
  }

  Future<void> _load() async {
    setState(() => _loading = true);
    try {
      final items = await widget.api.listPhotos();
      setState(() => _photos = items);
    } catch (_) {
      setState(() => _photos = []);
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _backupPhotosFromGallery() async {
    final picker = ImagePicker();
    final picked = await picker.pickMultiImage();
    if (picked.isEmpty) return;
    setState(() {
      _backingUp = true;
      _isErrorMsg = false;
      _statusMsg = 'Uploading ${picked.length} photo(s)...';
    });
    var okCount = 0;
    String? lastError;
    for (final xfile in picked) {
      try {
        await widget.api.uploadFile(
          File(xfile.path),
          mimeType: ApiClient.inferMimeType(xfile.path),
        );
        okCount++;
      } catch (e) {
        lastError = e.toString().replaceFirst('Exception: ', '');
      }
    }
    widget.onProfileChanged();
    await _load();
    if (mounted) {
      setState(() {
        _backingUp = false;
        _isErrorMsg = okCount < picked.length && lastError != null;
        _statusMsg = lastError != null && okCount < picked.length
            ? 'Backed up $okCount/${picked.length}. Error: $lastError'
            : 'Backed up $okCount/${picked.length} photo(s) to Vault.';
      });
    }
  }

  Future<bool> _ensureFolderPermission() async {
    if (!Platform.isAndroid) return true;
    final statuses = await [
      Permission.photos,
      Permission.videos,
      Permission.storage,
    ].request();
    final granted = statuses.values.any((s) => s.isGranted || s.isLimited);
    if (!granted && mounted) {
      setState(() {
        _isErrorMsg = true;
        _statusMsg = 'Storage/Media permission denied. Allow Photos & Videos in App Settings.';
      });
    }
    return granted;
  }

  Future<void> _syncSelectedFolders({bool silentIfEmpty = false}) async {
    if (_backingUp) return;
    if (_selectedFolders.isEmpty) {
      if (!silentIfEmpty && mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Select at least 1 folder first.')),
        );
      }
      return;
    }
    if (!await _ensureFolderPermission()) return;
    final ctrl = BackupController();
    _backupCtrl = ctrl;
    setState(() {
      _backingUp = true;
      _isPaused = false;
      _waitingNet = false;
      _isErrorMsg = false;
      _statusMsg = 'Scanning ${_selectedFolders.length} folder(s)...';
    });

    try {
      final res = await _backupService.syncSelectedFolders(
        widget.api,
        controller: ctrl,
        onProgress: (p) {
          if (!mounted) return;
          setState(() {
            _isPaused = p.paused;
            _waitingNet = p.waitingNetwork;
            if (p.waitingNetwork) {
              _statusMsg =
                  'Network lost — waiting to resume (${p.done + p.skipped}/${p.total})';
            } else if (p.paused) {
              _statusMsg =
                  'Paused (${p.done + p.skipped}/${p.total} · ${p.done} new)';
            } else if (p.currentFile.isNotEmpty) {
              _statusMsg =
                  'Auto-backup: ${p.done + p.skipped}/${p.total} (${p.done} new) · ${p.currentFile}';
            }
          });
        },
      );
      widget.onProfileChanged();
      await _load();
      if (mounted) {
        setState(() {
          _backingUp = false;
          _isPaused = false;
          _waitingNet = false;
          _backupCtrl = null;
          _isErrorMsg = res.failed > 0 && res.done == 0;
          if (res.cancelled) {
            _statusMsg =
                'Backup cancelled: ${res.done} uploaded, ${res.skipped} already backed up.';
          } else if (res.done == 0 && res.failed == 0 && silentIfEmpty) {
            _statusMsg = null;
          } else {
            _statusMsg =
                'Folder sync: ${res.done} uploaded, ${res.skipped} already backed up'
                '${res.failed > 0 ? ', ${res.failed} failed' : ''}.';
          }
        });
      }
    } catch (e) {
      if (mounted) {
        setState(() {
          _backingUp = false;
          _isPaused = false;
          _waitingNet = false;
          _backupCtrl = null;
          _isErrorMsg = true;
          _statusMsg =
              'Folder sync failed: ${e.toString().replaceFirst('Exception: ', '')}';
        });
      }
    }
  }

  Future<void> _openFolderSettings() async {
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      backgroundColor: const Color(0xFF0F172A),
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setModalState) => SafeArea(
          child: Padding(
            padding: const EdgeInsets.fromLTRB(16, 16, 16, 24),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                const Text(
                  'Auto-Backup Folders',
                  style: TextStyle(fontSize: 16, fontWeight: FontWeight.bold),
                ),
                const SizedBox(height: 6),
                const Text(
                  'Selected folders automatically upload new photos & videos when Photos opens or when you tap Sync Now.',
                  style: TextStyle(fontSize: 12, color: Color(0xFF94A3B8)),
                ),
                const SizedBox(height: 12),
                Wrap(
                  spacing: 6,
                  runSpacing: 6,
                  children: FolderBackupService.commonAndroidFolders.map((path) {
                    final label = path.split('/').last;
                    final selected = _selectedFolders.contains(path);
                    return FilterChip(
                      label: Text(label, style: const TextStyle(fontSize: 12)),
                      selected: selected,
                      onSelected: (val) async {
                        setModalState(() {
                          if (val) {
                            _selectedFolders.add(path);
                          } else {
                            _selectedFolders.remove(path);
                          }
                        });
                        await _backupService.setSelectedFolders(_selectedFolders);
                        if (mounted) setState(() {});
                      },
                    );
                  }).toList(),
                ),
                const SizedBox(height: 12),
                OutlinedButton.icon(
                  onPressed: () async {
                    final pickedDir = await FilePicker.platform.getDirectoryPath();
                    if (pickedDir == null || pickedDir.isEmpty) return;
                    if (!_selectedFolders.contains(pickedDir)) {
                      setModalState(() => _selectedFolders.add(pickedDir));
                      await _backupService.setSelectedFolders(_selectedFolders);
                      if (mounted) setState(() {});
                    }
                  },
                  icon: const Icon(Icons.create_new_folder_outlined, size: 18),
                  label: const Text('Pick Custom Folder'),
                ),
                if (_selectedFolders.isNotEmpty) ...[
                  const SizedBox(height: 10),
                  ..._selectedFolders.map(
                    (f) => ListTile(
                      dense: true,
                      contentPadding: EdgeInsets.zero,
                      leading: const Icon(Icons.folder, color: Color(0xFF38BDF8), size: 18),
                      title: Text(f, style: const TextStyle(fontSize: 12)),
                      trailing: IconButton(
                        icon: const Icon(Icons.close, size: 16),
                        onPressed: () async {
                          setModalState(() => _selectedFolders.remove(f));
                          await _backupService.setSelectedFolders(_selectedFolders);
                          if (mounted) setState(() {});
                        },
                      ),
                    ),
                  ),
                ],
                const SizedBox(height: 12),
                FilledButton.icon(
                  onPressed: () {
                    Navigator.pop(ctx);
                    _syncSelectedFolders();
                  },
                  icon: const Icon(Icons.cloud_sync),
                  label: const Text('Sync Selected Folders Now'),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final authHeaders = <String, String>{
      if (widget.api.token != null && widget.api.token!.isNotEmpty)
        'Authorization': 'Bearer ${widget.api.token}',
    };
    return PopScope(
      canPop: !_backingUp,
      onPopInvokedWithResult: (didPop, _) async {
        if (didPop || !_backingUp) return;
        final action = await showDialog<String>(
          context: context,
          builder: (ctx) => AlertDialog(
            backgroundColor: const Color(0xFF0F172A),
            title: const Text('Backup in progress'),
            content: const Text('Pause, cancel, or keep backup running?'),
            actions: [
              TextButton(
                onPressed: () => Navigator.pop(ctx, 'keep'),
                child: const Text('Keep Running'),
              ),
              TextButton(
                onPressed: () => Navigator.pop(ctx, 'pause'),
                child: const Text('Pause'),
              ),
              FilledButton(
                onPressed: () => Navigator.pop(ctx, 'cancel'),
                child: const Text('Cancel Backup'),
              ),
            ],
          ),
        );
        if (action == 'pause') {
          _backupCtrl?.pause();
          if (mounted) setState(() => _isPaused = true);
        } else if (action == 'cancel') {
          _backupCtrl?.cancel();
        }
      },
      child: Scaffold(
        floatingActionButton: FloatingActionButton.extended(
          onPressed: _backingUp ? null : _backupPhotosFromGallery,
          icon: Icon(_backingUp ? Icons.sync : Icons.add_a_photo),
          label: Text(_backingUp ? 'Backing up...' : 'Backup Photos'),
        ),
        body: Column(
          children: [
            if (_selectedIds.isEmpty)
              Container(
                color: const Color(0xFF0F172A),
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                child: Row(
                children: [
                  const Icon(Icons.folder_copy_outlined, size: 16, color: Color(0xFF38BDF8)),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          _selectedFolders.isEmpty
                              ? 'Auto-backup: no folders selected'
                              : 'Auto-backup: ${_selectedFolders.length} folder(s)',
                          style: const TextStyle(fontSize: 12, color: Color(0xFFCBD5E1)),
                          overflow: TextOverflow.ellipsis,
                        ),
                        Text(
                          'Vault Photos: ${_photos.length}',
                          style: const TextStyle(fontSize: 10, color: Color(0xFF94A3B8)),
                        ),
                      ],
                    ),
                  ),
                  Switch(
                    value: _autoBackupEnabled,
                    onChanged: (v) async {
                      setState(() => _autoBackupEnabled = v);
                      await _backupService.setAutoBackupEnabled(v);
                      if (v && _selectedFolders.isNotEmpty) {
                        _syncSelectedFolders();
                      }
                    },
                  ),
                  IconButton(
                    tooltip: 'Manage Backup Folders',
                    icon: const Icon(Icons.settings_outlined, size: 18),
                    onPressed: _openFolderSettings,
                  ),
                  IconButton(
                    tooltip: 'Sync Folders Now',
                    icon: const Icon(Icons.sync, size: 18),
                    onPressed: _backingUp ? null : () => _syncSelectedFolders(),
                  ),
                ],
              ),
            ) else
              FileActionBar(
                selectedCount: _selectedIds.length,
                totalCount: _photos.length,
                showAlbum: true,
                onSelectAll: () {
                  setState(() {
                    if (_selectedIds.length == _photos.length) {
                      _selectedIds.clear();
                    } else {
                      _selectedIds.addAll(_photos.map((p) => p['id'].toString()));
                    }
                  });
                },
                onDownloadSelected: () {
                  final sel = _photos
                      .where((p) => _selectedIds.contains(p['id'].toString()))
                      .cast<Map<String, dynamic>>()
                      .toList();
                  FileActionsHelper.bulkDownloadMedia(context, widget.api, sel);
                },
                onShareSelected: () {
                  if (_selectedIds.length == 1) {
                    final id = _selectedIds.first;
                    final item = _photos.firstWhere(
                      (p) => p['id'].toString() == id,
                      orElse: () => null,
                    );
                    if (item is Map<String, dynamic>) {
                      FileActionsHelper.shareFileLink(context, widget.api, item);
                    }
                  } else {
                    FileActionsHelper.createAlbumDialog(
                      context,
                      widget.api,
                      _selectedIds.toList(),
                      () => setState(() => _selectedIds.clear()),
                    );
                  }
                },
                onCreateAlbum: () => FileActionsHelper.createAlbumDialog(
                  context,
                  widget.api,
                  _selectedIds.toList(),
                  () => setState(() => _selectedIds.clear()),
                ),
                onStarSelected: () => FileActionsHelper.bulkStar(
                  context,
                  widget.api,
                  _selectedIds.toList(),
                  true,
                  () {
                    setState(() => _selectedIds.clear());
                    _load();
                  },
                ),
                onDeleteSelected: () => FileActionsHelper.bulkMoveToBin(
                  context,
                  widget.api,
                  _selectedIds.toList(),
                  () {
                    setState(() => _selectedIds.clear());
                    widget.onProfileChanged();
                    _load();
                  },
                ),
                onClear: () => setState(() => _selectedIds.clear()),
              ),
            if (_statusMsg != null)
              Container(
                width: double.infinity,
                color: _isErrorMsg
                    ? const Color(0xFF7F1D1D)
                    : _waitingNet || _isPaused
                        ? const Color(0xFF78350F)
                        : const Color(0xFF064E3B),
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                child: Row(
                  children: [
                    Expanded(
                      child: Text(
                        _statusMsg!,
                        style: const TextStyle(fontSize: 12, color: Colors.white),
                      ),
                    ),
                    if (_backingUp) ...[
                      IconButton(
                        tooltip: _isPaused ? 'Resume Backup' : 'Pause Backup',
                        visualDensity: VisualDensity.compact,
                        icon: Icon(
                          _isPaused ? Icons.play_arrow : Icons.pause,
                          size: 18,
                          color: Colors.white,
                        ),
                        onPressed: () {
                          if (_isPaused) {
                            _backupCtrl?.resume();
                            setState(() => _isPaused = false);
                          } else {
                            _backupCtrl?.pause();
                            setState(() => _isPaused = true);
                          }
                        },
                      ),
                      IconButton(
                        tooltip: 'Cancel Backup',
                        visualDensity: VisualDensity.compact,
                        icon: const Icon(Icons.close, size: 18, color: Colors.white),
                        onPressed: () => _backupCtrl?.cancel(),
                      ),
                    ],
                  ],
                ),
              ),
          Expanded(
            child: _loading
                ? const Center(child: CircularProgressIndicator())
                : _photos.isEmpty
                    ? const Center(child: Text('No photos yet. Tap Backup Photos to upload.'))
                    : RefreshIndicator(
                        onRefresh: _load,
                        child: GridView.builder(
                          padding: const EdgeInsets.all(6),
                          gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(
                            crossAxisCount: 3,
                            crossAxisSpacing: 4,
                            mainAxisSpacing: 4,
                          ),
                          itemCount: _photos.length,
                          itemBuilder: (_, idx) {
                            final item = _photos[idx] as Map<String, dynamic>;
                            final id = item['id'].toString();
                            final isSelected = _selectedIds.contains(id);
                            return GestureDetector(
                              onLongPress: () => setState(() {
                                if (isSelected) {
                                  _selectedIds.remove(id);
                                } else {
                                  _selectedIds.add(id);
                                }
                              }),
                              onTap: () {
                                if (_selectedIds.isNotEmpty) {
                                  setState(() {
                                    if (isSelected) {
                                      _selectedIds.remove(id);
                                    } else {
                                      _selectedIds.add(id);
                                    }
                                  });
                                  return;
                                }
                                Navigator.of(context).push(
                                  MaterialPageRoute<void>(
                                    builder: (_) => FullScreenGallery(
                                      api: widget.api,
                                      items: _photos.cast<Map<String, dynamic>>(),
                                      initialIndex: idx,
                                    ),
                                  ),
                                );
                              },
                              child: Stack(
                                fit: StackFit.expand,
                                children: [
                                  Container(
                                    decoration: isSelected
                                        ? BoxDecoration(
                                            border: Border.all(
                                              color: const Color(0xFF38BDF8),
                                              width: 2.5,
                                            ),
                                          )
                                        : null,
                                    child: Image.network(
                                      widget.api.thumbUrl(id),
                                      headers: authHeaders,
                                      cacheWidth: 360,
                                      fit: BoxFit.cover,
                                      errorBuilder: (_, __, ___) => Image.network(
                                        widget.api.streamUrl(id),
                                        headers: authHeaders,
                                        cacheWidth: 360,
                                        fit: BoxFit.cover,
                                        errorBuilder: (_, __, ___) => Container(
                                          color: const Color(0xFF0F172A),
                                          child: const Icon(Icons.image, color: Color(0xFF475569)),
                                        ),
                                      ),
                                    ),
                                  ),
                                  if (_selectedIds.isNotEmpty)
                                    Positioned(
                                      top: 4,
                                      left: 4,
                                      child: Icon(
                                        isSelected ? Icons.check_circle : Icons.radio_button_unchecked,
                                        color: isSelected ? const Color(0xFF38BDF8) : Colors.white70,
                                        size: 20,
                                      ),
                                    ),
                                ],
                              ),
                            );
                          },
                        ),
                      ),
          ),
        ],
      ),
    ),
    );
  }
}
