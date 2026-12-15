package gdrive

import (
	"context"
	"sort"
	"sync"
)

// PoolEntry holds a single Master Drive client and its routing flags.
type PoolEntry struct {
	ID            int
	RootFolderID  string
	IsWriteTarget bool
	IsReadOnly    bool
	Client        DriveClient
}

// MasterDrivePool routes Drive operations across 1..N Master Google Drive accounts.
type MasterDrivePool struct {
	mu      sync.RWMutex
	primary DriveClient
	entries map[int]*PoolEntry
}

// NewMasterDrivePool creates a pool with the primary DriveClient as fallback.
func NewMasterDrivePool(primary DriveClient) *MasterDrivePool {
	return &MasterDrivePool{
		primary: primary,
		entries: make(map[int]*PoolEntry),
	}
}

// Register adds or updates a Master Drive in the pool.
func (p *MasterDrivePool) Register(id int, rootFolderID string, isWriteTarget, isReadOnly bool, client DriveClient) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if isWriteTarget {
		for _, e := range p.entries {
			e.IsWriteTarget = false
		}
	}
	p.entries[id] = &PoolEntry{
		ID:            id,
		RootFolderID:  rootFolderID,
		IsWriteTarget: isWriteTarget,
		IsReadOnly:    isReadOnly,
		Client:        client,
	}
}

// SetWriteTarget marks one drive as the active write target.
func (p *MasterDrivePool) SetWriteTarget(id int) {
	p.mu.Lock()
	defer p.mu.Unlock()
	for _, e := range p.entries {
		e.IsWriteTarget = (e.ID == id)
	}
}

// SetReadOnly toggles read-only status for a drive.
func (p *MasterDrivePool) SetReadOnly(id int, readOnly bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if e, ok := p.entries[id]; ok {
		e.IsReadOnly = readOnly
	}
}

// Remove deletes a drive from the in-memory pool.
func (p *MasterDrivePool) Remove(id int) {
	p.mu.Lock()
	defer p.mu.Unlock()
	delete(p.entries, id)
}

// DriveFor returns the DriveClient for the given master_drive_id (falling back to primary).
func (p *MasterDrivePool) DriveFor(id int) DriveClient {
	if p == nil {
		return nil
	}
	p.mu.RLock()
	defer p.mu.RUnlock()
	if e, ok := p.entries[id]; ok && e.Client != nil {
		return e.Client
	}
	return p.primary
}

// WriteDrive returns the active write target (id, rootFolderID, client).
func (p *MasterDrivePool) WriteDrive() (int, string, DriveClient) {
	if p == nil {
		return 1, "", nil
	}
	p.mu.RLock()
	defer p.mu.RUnlock()
	for _, e := range p.entries {
		if e.IsWriteTarget && !e.IsReadOnly && e.Client != nil && e.Client.IsConfigured() {
			return e.ID, e.RootFolderID, e.Client
		}
	}
	// Fallback to any non-readonly configured drive
	ids := make([]int, 0, len(p.entries))
	for id := range p.entries {
		ids = append(ids, id)
	}
	sort.Ints(ids)
	for _, id := range ids {
		e := p.entries[id]
		if !e.IsReadOnly && e.Client != nil && e.Client.IsConfigured() {
			return e.ID, e.RootFolderID, e.Client
		}
	}
	if e, ok := p.entries[1]; ok && e.Client != nil {
		return 1, e.RootFolderID, e.Client
	}
	return 1, "", p.primary
}

// CombinedQuota sums live Google Drive quotas across all configured Master Drives.
func (p *MasterDrivePool) CombinedQuota(ctx context.Context) (*DriveQuota, map[int]*DriveQuota) {
	perDrive := make(map[int]*DriveQuota)
	if p == nil {
		return nil, perDrive
	}
	p.mu.RLock()
	snapshot := make([]*PoolEntry, 0, len(p.entries))
	for _, e := range p.entries {
		snapshot = append(snapshot, e)
	}
	primary := p.primary
	p.mu.RUnlock()

	if len(snapshot) == 0 && primary != nil && primary.IsConfigured() {
		if dq, err := primary.GetDriveQuota(ctx); err == nil && dq != nil {
			perDrive[1] = dq
			return &DriveQuota{Limit: dq.Limit, Usage: dq.Usage}, perDrive
		}
		return nil, perDrive
	}

	var totalLimit, totalUsage int64
	var anyOK bool
	for _, e := range snapshot {
		if e.Client == nil || !e.Client.IsConfigured() {
			continue
		}
		if dq, err := e.Client.GetDriveQuota(ctx); err == nil && dq != nil {
			perDrive[e.ID] = dq
			totalLimit += dq.Limit
			totalUsage += dq.Usage
			anyOK = true
		}
	}
	if !anyOK {
		return nil, perDrive
	}
	return &DriveQuota{Limit: totalLimit, Usage: totalUsage}, perDrive
}
