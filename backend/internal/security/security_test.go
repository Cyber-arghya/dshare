package security

import (
	"testing"
	"time"
)

func TestHashAndVerifyPassword(t *testing.T) {
	hash, err := HashPassword("Sup3rS3cret!")
	if err != nil {
		t.Fatalf("HashPassword failed: %v", err)
	}

	ok, err := VerifyPassword("Sup3rS3cret!", hash)
	if err != nil || !ok {
		t.Fatalf("expected password to verify, got ok=%v err=%v", ok, err)
	}

	ok, err = VerifyPassword("WrongPassword", hash)
	if err != nil {
		t.Fatalf("VerifyPassword returned error on mismatch: %v", err)
	}
	if ok {
		t.Fatal("expected wrong password to fail verification")
	}

	if _, err := HashPassword("short"); err == nil {
		t.Fatal("expected short password to be rejected")
	}
}

func TestIssueAndParseJWT(t *testing.T) {
	secret := "0123456789abcdef0123456789abcdef"
	token, err := IssueJWT("user-123", "admin", secret, time.Hour)
	if err != nil {
		t.Fatalf("IssueJWT failed: %v", err)
	}

	claims, err := ParseJWT(token, secret)
	if err != nil {
		t.Fatalf("ParseJWT failed: %v", err)
	}
	if claims.UserID != "user-123" || claims.Role != "admin" {
		t.Fatalf("unexpected claims: %+v", claims)
	}

	if _, err := ParseJWT(token, "wrong-secret-0123456789abcdef012345"); err == nil {
		t.Fatal("expected tampered secret to fail")
	}
}

func TestGenerateRandomHex(t *testing.T) {
	a, err := GenerateRandomHex(16)
	if err != nil || len(a) != 32 {
		t.Fatalf("expected 32 hex chars, got %q (err=%v)", a, err)
	}
	b, _ := GenerateRandomHex(16)
	if a == b {
		t.Fatal("expected distinct random hex values")
	}
}
