import 'dart:io';
import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:open_filex/open_filex.dart';
import '../services/api_client.dart';
import 'full_screen_gallery.dart';

class VaultTab extends StatefulWidget {
  final ApiClient api;
  final VoidCallback onProfileChanged;

  const VaultTab({
    super.key,
    required this.api,
    required this.onProfileChanged,
  });

  @override
  State<VaultTab> createState() => _VaultTabState();
}

class _VaultTabState extends State<VaultTab> {
  List<dynamic> _files = [];
  bool _loading = true;
  bool _uploading = false;
  String? _error;
  final List<Map<String, String>> _crumbs = [];

  String? get _currentFolderId => _crumbs.isEmpty ? null : _crumbs.last['id'];

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final list = await widget.api.listFiles(parentId: _currentFolderId);
      setState(() => _files = list);
    } catch (e) {
      setState(() => _error = e.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _pickAndUpload() async {
    final res = await FilePicker.platform.pickFiles(allowMultiple: true);
    if (res == null || res.files.isEmpty) return;
    setState(() {
      _uploading = true;
      _error = null;
    });
    try {
      for (final pf in res.files) {
        if (pf.path == null) continue;
        await widget.api.uploadFile(
          File(pf.path!),
          parentFolderId: _currentFolderId,
        );
      }
      widget.onProfileChanged();
      await _load();
    } catch (e) {
      setState(() => _error = e.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted) setState(() => _uploading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      floatingActionButton: FloatingActionButton.extended(
        onPressed: _uploading ? null : _pickAndUpload,
        icon: Icon(_uploading ? Icons.hourglass_top : Icons.upload_file),
        label: Text(_uploading ? 'Uploading...' : 'Upload'),
      ),
      body: RefreshIndicator(
        onRefresh: _load,
        child: Column(
          children: [
            if (_crumbs.isNotEmpty)
              Container(
                width: double.infinity,
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                color: const Color(0xFF0F172A),
                child: Wrap(
                  spacing: 6,
                  crossAxisAlignment: WrapCrossAlignment.center,
                  children: [
                    ActionChip(
                      label: const Text('My Vault'),
                      onPressed: () {
                        _crumbs.clear();
                        _load();
                      },
                    ),
                    for (var i = 0; i < _crumbs.length; i++)
                      ActionChip(
                        label: Text(_crumbs[i]['name'] ?? 'Folder'),
                        onPressed: () {
                          _crumbs.removeRange(i + 1, _crumbs.length);
                          _load();
                        },
                      ),
                  ],
                ),
              ),
            if (_error != null)
              Padding(
                padding: const EdgeInsets.all(12),
                child: Text(_error!, style: const TextStyle(color: Color(0xFFFDA4AF))),
              ),
            Expanded(
              child: _loading
                  ? const Center(child: CircularProgressIndicator())
                  : _files.isEmpty
                      ? const Center(child: Text('This folder is empty.'))
                      : ListView.separated(
                          itemCount: _files.length,
                          separatorBuilder: (_, __) => const Divider(height: 1, color: Color(0xFF1E293B)),
                          itemBuilder: (_, idx) {
                            final f = _files[idx] as Map<String, dynamic>;
                            final isFolder = f['is_folder'] == true;
                            final name = (f['name'] ?? 'File').toString();
                            final size = (f['size_bytes'] as num?) ?? 0;
                            return ListTile(
                              leading: Icon(
                                isFolder ? Icons.folder : Icons.insert_drive_file,
                                color: isFolder ? const Color(0xFFFBBF24) : const Color(0xFF38BDF8),
                              ),
                              title: Text(name, maxLines: 1, overflow: TextOverflow.ellipsis),
                              subtitle: Text(
                                isFolder ? 'Folder' : formatBytes(size),
                                style: const TextStyle(fontSize: 12, color: Color(0xFF94A3B8)),
                              ),
                              onTap: () async {
                                if (isFolder) {
                                  _crumbs.add({
                                    'id': f['id'].toString(),
                                    'name': name,
                                  });
                                  await _load();
                                } else {
                                  final mime = (f['mime_type'] ?? '').toString().toLowerCase();
                                  final id = f['id'].toString();
                                  if (mime.startsWith('image/')) {
                                    final images = _files
                                        .where((x) => (x['mime_type'] ?? '')
                                            .toString()
                                            .toLowerCase()
                                            .startsWith('image/'))
                                        .cast<Map<String, dynamic>>()
                                        .toList();
                                    final imgIdx = images.indexWhere((x) => x['id'].toString() == id);
                                    if (!context.mounted) return;
                                    await Navigator.of(context).push(
                                      MaterialPageRoute<void>(
                                        builder: (_) => FullScreenGallery(
                                          api: widget.api,
                                          items: images,
                                          initialIndex: imgIdx < 0 ? 0 : imgIdx,
                                        ),
                                      ),
                                    );
                                  } else {
                                    if (!context.mounted) return;
                                    ScaffoldMessenger.of(context).showSnackBar(
                                      SnackBar(content: Text('Opening $name...')),
                                    );
                                    try {
                                      final localFile = await widget.api.downloadToTemp(id, name);
                                      final res = await OpenFilex.open(localFile.path);
                                      if (res.type != ResultType.done && context.mounted) {
                                        ScaffoldMessenger.of(context).showSnackBar(
                                          SnackBar(content: Text('Cannot open $name: ${res.message}')),
                                        );
                                      }
                                    } catch (e) {
                                      if (context.mounted) {
                                        ScaffoldMessenger.of(context).showSnackBar(
                                          SnackBar(content: Text('Open failed: $e')),
                                        );
                                      }
                                    }
                                  }
                                }
                              },
                            );
                          },
                        ),
            ),
          ],
        ),
      ),
    );
  }
}
