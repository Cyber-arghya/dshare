package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
)

func main() {
	reader := bufio.NewReader(os.Stdin)

	fmt.Print("Enter Google Client ID: ")
	clientID, _ := reader.ReadString('\n')
	clientID = strings.TrimSpace(clientID)

	fmt.Print("Enter Google Client Secret: ")
	clientSecret, _ := reader.ReadString('\n')
	clientSecret = strings.TrimSpace(clientSecret)

	redirectURI := "http://localhost:8080/migrate/google/callback"
	params := url.Values{}
	params.Set("client_id", clientID)
	params.Set("redirect_uri", redirectURI)
	params.Set("response_type", "code")
	params.Set("scope", "https://www.googleapis.com/auth/drive")
	params.Set("access_type", "offline")
	params.Set("prompt", "consent")

	fmt.Printf("\n1. Open this URL in your browser:\n\nhttps://accounts.google.com/o/oauth2/v2/auth?%s\n\n", params.Encode())
	fmt.Print("2. Paste the authorization 'code' parameter from the redirect URL: ")
	code, _ := reader.ReadString('\n')
	code = strings.TrimSpace(code)

	form := url.Values{}
	form.Set("code", code)
	form.Set("client_id", clientID)
	form.Set("client_secret", clientSecret)
	form.Set("redirect_uri", redirectURI)
	form.Set("grant_type", "authorization_code")

	res, err := http.PostForm("https://oauth2.googleapis.com/token", form)
	if err != nil {
		fmt.Fprintf(os.Stderr, "Request failed: %v\n", err)
		os.Exit(1)
	}
	defer res.Body.Close()

	body, _ := io.ReadAll(res.Body)
	if res.StatusCode != http.StatusOK {
		fmt.Fprintf(os.Stderr, "Token exchange failed (%d): %s\n", res.StatusCode, string(body))
		os.Exit(1)
	}

	var parsed struct {
		RefreshToken string `json:"refresh_token"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil || parsed.RefreshToken == "" {
		fmt.Fprintf(os.Stderr, "No refresh_token returned: %s\n", string(body))
		os.Exit(1)
	}

	fmt.Printf("\nSUCCESS! Add this to your .env:\nGOOGLE_REFRESH_TOKEN=%s\n", parsed.RefreshToken)
}
