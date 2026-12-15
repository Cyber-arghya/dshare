import 'dart:io';
import 'package:flutter/material.dart';
import 'package:gal/gal.dart';
import 'package:http/http.dart' as http;
import 'package:image_picker/image_picker.dart';
import 'package:path_provider/path_provider.dart';
import '../services/api_client.dart';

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
  List<dynamic> _photos = [];
  bool _loading = true;
  bool _backingUp = false;
  String? _statusMsg;

  @override
  void initState() {
    super.initState();
    _load();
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
      _statusMsg = 'Backing up ${picked.length} photo(s)...';
    });
    var okCount = 0;
    for (final xfile in picked) {
      try {
        await widget.api.uploadFile(
          File(xfile.path),
          mimeType: 'image/jpeg',
        );
        okCount++;
      } catch (_) {}
    }
    widget.onProfileChanged();
    await _load();
    if (mounted) {
      setState(() {
        _backingUp = false;
        _statusMsg = 'Backed up $okCount/${picked.length} photo(s) to Vault.';
      });
    }
  }

  Future<void> _saveToGallery(Map<String, dynamic> item) async {
    final id = item['id'].toString();
    final name = (item['name'] ?? 'photo.jpg').toString();
    final isVideo = (item['mime_type'] ?? '').toString().startsWith('video/');
    try {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Saving $name to Gallery...')),
      );
      final res = await http.get(Uri.parse(widget.api.streamUrl(id)));
      if (res.statusCode >= 400) throw Exception('Download failed');
      final dir = await getTemporaryDirectory();
      final tmp = File('${dir.path}/$name');
      await tmp.writeAsBytes(res.bodyBytes);
      if (isVideo) {
        await Gal.putVideo(tmp.path);
      } else {
        await Gal.putImage(tmp.path);
      }
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Saved $name to Gallery!')),
        );
      }
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Save failed: $e')),
        );
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      floatingActionButton: FloatingActionButton.extended(
        onPressed: _backingUp ? null : _backupPhotosFromGallery,
        icon: Icon(_backingUp ? Icons.sync : Icons.add_a_photo),
        label: Text(_backingUp ? 'Backing up...' : 'Backup Photos'),
      ),
      body: Column(
        children: [
          if (_statusMsg != null)
            Container(
              width: double.infinity,
              color: const Color(0xFF064E3B),
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
              child: Text(_statusMsg!, style: const TextStyle(fontSize: 12, color: Colors.white)),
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
                            return GestureDetector(
                              onTap: () => showDialog(
                                context: context,
                                builder: (_) => Dialog(
                                  backgroundColor: Colors.black,
                                  child: Column(
                                    mainAxisSize: MainAxisSize.min,
                                    children: [
                                      Image.network(
                                        widget.api.streamUrl(id),
                                        fit: BoxFit.contain,
                                        errorBuilder: (_, __, ___) => const Padding(
                                          padding: EdgeInsets.all(32),
                                          child: Icon(Icons.broken_image, size: 48),
                                        ),
                                      ),
                                      Padding(
                                        padding: const EdgeInsets.all(8),
                                        child: Row(
                                          mainAxisAlignment: MainAxisAlignment.spaceBetween,
                                          children: [
                                            Expanded(
                                              child: Text(
                                                (item['name'] ?? '').toString(),
                                                overflow: TextOverflow.ellipsis,
                                                style: const TextStyle(fontSize: 12),
                                              ),
                                            ),
                                            FilledButton.icon(
                                              onPressed: () {
                                                Navigator.pop(context);
                                                _saveToGallery(item);
                                              },
                                              icon: const Icon(Icons.download, size: 16),
                                              label: const Text('Save to Gallery'),
                                            ),
                                          ],
                                        ),
                                      ),
                                    ],
                                  ),
                                ),
                              ),
                              child: Image.network(
                                widget.api.thumbUrl(id),
                                fit: BoxFit.cover,
                                errorBuilder: (_, __, ___) => Container(
                                  color: const Color(0xFF0F172A),
                                  child: const Icon(Icons.image, color: Color(0xFF475569)),
                                ),
                              ),
                            );
                          },
                        ),
                      ),
          ),
        ],
      ),
    );
  }
}
