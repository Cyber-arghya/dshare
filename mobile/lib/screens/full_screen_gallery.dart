import 'dart:io';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:gal/gal.dart';
import '../services/api_client.dart';

class FullScreenGallery extends StatefulWidget {
  final ApiClient api;
  final List<Map<String, dynamic>> items;
  final int initialIndex;

  const FullScreenGallery({
    super.key,
    required this.api,
    required this.items,
    required this.initialIndex,
  });

  @override
  State<FullScreenGallery> createState() => _FullScreenGalleryState();
}

class _FullScreenGalleryState extends State<FullScreenGallery>
    with SingleTickerProviderStateMixin {
  late final PageController _pageCtrl;
  late final TransformationController _transformCtrl;
  late final AnimationController _animCtrl;
  Animation<Matrix4>? _matrixAnim;
  Offset? _doubleTapPos;
  late int _index;
  bool _isZoomed = false;
  final Map<String, File> _memFiles = {};
  final Set<String> _inFlight = {};

  @override
  void initState() {
    super.initState();
    _index = widget.initialIndex.clamp(0, widget.items.length - 1);
    _pageCtrl = PageController(initialPage: _index);
    _transformCtrl = TransformationController();
    _animCtrl = AnimationController(
      vsync: this,
      duration: const Duration(milliseconds: 220),
    )..addListener(() {
        if (_matrixAnim != null) {
          _transformCtrl.value = _matrixAnim!.value;
          _syncZoomFlag();
        }
      });
    _transformCtrl.addListener(_syncZoomFlag);
    _preloadAround(_index);
  }

  void _syncZoomFlag() {
    final scale = _transformCtrl.value.getMaxScaleOnAxis();
    final zoomed = scale > 1.05;
    if (zoomed != _isZoomed && mounted) {
      setState(() => _isZoomed = zoomed);
    }
  }

  void _handleDoubleTap() {
    final currentScale = _transformCtrl.value.getMaxScaleOnAxis();
    final Matrix4 target;
    if (currentScale > 1.05) {
      target = Matrix4.identity();
    } else {
      final pos = _doubleTapPos ?? Offset.zero;
      const zoom = 2.5;
      target = Matrix4.identity()
        ..translate(-pos.dx * (zoom - 1), -pos.dy * (zoom - 1))
        ..scale(zoom);
    }
    _matrixAnim = Matrix4Tween(begin: _transformCtrl.value, end: target).animate(
      CurvedAnimation(parent: _animCtrl, curve: Curves.easeOutCubic),
    );
    _animCtrl.forward(from: 0);
  }

  @override
  void dispose() {
    _transformCtrl.removeListener(_syncZoomFlag);
    _transformCtrl.dispose();
    _animCtrl.dispose();
    _pageCtrl.dispose();
    super.dispose();
  }

  void _preloadAround(int center) {
    for (final offset in [0, -1, 1, 2]) {
      final idx = center + offset;
      if (idx < 0 || idx >= widget.items.length) continue;
      final item = widget.items[idx];
      final id = item['id'].toString();
      final mime = (item['mime_type'] ?? '').toString().toLowerCase();
      if (!mime.startsWith('image/')) continue;
      _ensureCached(id, (item['name'] ?? 'photo.jpg').toString());
    }
  }

  Future<File?> _ensureCached(String id, String name) async {
    if (_memFiles.containsKey(id)) return _memFiles[id];
    if (_inFlight.contains(id)) return null;
    _inFlight.add(id);
    try {
      final f = await widget.api.downloadToTemp(id, name, persistentCache: true);
      if (mounted) {
        setState(() => _memFiles[id] = f);
      } else {
        _memFiles[id] = f;
      }
      return f;
    } catch (_) {
      return null;
    } finally {
      _inFlight.remove(id);
    }
  }

  Future<void> _saveCurrentToGallery() async {
    final item = widget.items[_index];
    final id = item['id'].toString();
    final name = (item['name'] ?? 'photo.jpg').toString();
    final isVideo = (item['mime_type'] ?? '').toString().toLowerCase().startsWith('video/');
    try {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Saving $name to Gallery...')),
      );
      final file = _memFiles[id] ??
          await widget.api.downloadToTemp(id, name, persistentCache: true);
      if (isVideo) {
        await Gal.putVideo(file.path);
      } else {
        await Gal.putImage(file.path);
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

  Future<void> _copyCurrentLink() async {
    final item = widget.items[_index];
    final id = item['id'].toString();
    try {
      final tok = await widget.api.getMediaToken(id);
      final link = '${widget.api.baseUrl}/files/$id/stream?token=${Uri.encodeComponent(tok)}';
      await Clipboard.setData(ClipboardData(text: link));
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Media link copied!')),
        );
      }
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Copy failed: $e')),
        );
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final current = widget.items[_index];
    final title = (current['name'] ?? 'Photo').toString();
    final authHeaders = <String, String>{
      if (widget.api.token != null && widget.api.token!.isNotEmpty)
        'Authorization': 'Bearer ${widget.api.token}',
    };

    return Scaffold(
      backgroundColor: Colors.black,
      appBar: AppBar(
        backgroundColor: Colors.black87,
        foregroundColor: Colors.white,
        title: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(title, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 14)),
            Text(
              '${_index + 1} / ${widget.items.length}',
              style: const TextStyle(fontSize: 11, color: Color(0xFF94A3B8)),
            ),
          ],
        ),
        actions: [
          IconButton(
            tooltip: 'Copy Link',
            icon: const Icon(Icons.copy),
            onPressed: _copyCurrentLink,
          ),
          IconButton(
            tooltip: 'Save to Gallery',
            icon: const Icon(Icons.download),
            onPressed: _saveCurrentToGallery,
          ),
        ],
      ),
      body: PageView.builder(
        controller: _pageCtrl,
        physics: _isZoomed
            ? const NeverScrollableScrollPhysics()
            : const BouncingScrollPhysics(),
        itemCount: widget.items.length,
        onPageChanged: (i) {
          _transformCtrl.value = Matrix4.identity();
          setState(() {
            _index = i;
            _isZoomed = false;
          });
          _preloadAround(i);
        },
        itemBuilder: (_, idx) {
          final item = widget.items[idx];
          final id = item['id'].toString();
          final cached = _memFiles[id];
          return GestureDetector(
            onDoubleTapDown: (details) => _doubleTapPos = details.localPosition,
            onDoubleTap: _handleDoubleTap,
            child: InteractiveViewer(
              transformationController: idx == _index ? _transformCtrl : null,
              minScale: 1.0,
              maxScale: 4.5,
              panEnabled: _isZoomed,
              child: Center(
                child: cached != null
                    ? Image.file(cached, fit: BoxFit.contain)
                    : Image.network(
                        widget.api.streamUrl(id),
                        headers: authHeaders,
                        fit: BoxFit.contain,
                        loadingBuilder: (_, child, progress) {
                          if (progress == null) return child;
                          return const Center(child: CircularProgressIndicator());
                        },
                        errorBuilder: (_, __, ___) => const Icon(
                          Icons.broken_image,
                          color: Colors.white54,
                          size: 56,
                        ),
                      ),
              ),
            ),
          );
        },
      ),
    );
  }
}
