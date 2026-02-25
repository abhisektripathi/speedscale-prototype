package main

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"strings"
	"sync"
	"time"
)

// ─── Models ───────────────────────────────────────────────────────────────────

type User struct {
	ID        string    `json:"id"`
	Email     string    `json:"email"`
	Name      string    `json:"name"`
	Phone     string    `json:"phone"`
	Address   Address   `json:"address"`
	Tier      string    `json:"tier"` // free, pro, enterprise
	CreatedAt time.Time `json:"createdAt"`
	UpdatedAt time.Time `json:"updatedAt"`
}

type Address struct {
	Line1   string `json:"line1"`
	City    string `json:"city"`
	State   string `json:"state"`
	Zip     string `json:"zip"`
	Country string `json:"country"`
}

type TokenPair struct {
	AccessToken  string `json:"accessToken"`
	RefreshToken string `json:"refreshToken"`
	ExpiresIn    int    `json:"expiresIn"`
	UserID       string `json:"userId"`
}

// ─── Auth config ─────────────────────────────────────────────────────────────

var (
	jwtSecret     = getenvDefault("JWT_SECRET", "speedscale-demo-jwt-secret-32chars")
	serviceAPIKey = getenvDefault("SERVICE_API_KEY", "svc-internal-ecommerce-2026")
)

func getenvDefault(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

// ─── In-memory store ─────────────────────────────────────────────────────────

type Store struct {
	mu           sync.RWMutex
	users        map[string]*User
	emailIndex   map[string]string // email -> userId
	refreshTokens map[string]string // token -> userId
}

func NewStore() *Store {
	return &Store{
		users:         make(map[string]*User),
		emailIndex:    make(map[string]string),
		refreshTokens: make(map[string]string),
	}
}

var store = NewStore()

// ─── Helpers ─────────────────────────────────────────────────────────────────

func generateID(prefix string) string {
	b := make([]byte, 8)
	rand.Read(b)
	return prefix + hex.EncodeToString(b)
}

func generateToken() string {
	b := make([]byte, 32)
	rand.Read(b)
	return hex.EncodeToString(b)
}

func generateJWT(userID, email, tier string) (string, error) {
	now := time.Now().Unix()

	headerJSON, _ := json.Marshal(map[string]string{"alg": "HS256", "typ": "JWT"})
	payloadJSON, _ := json.Marshal(map[string]any{
		"sub":   userID,
		"email": email,
		"tier":  tier,
		"iat":   now,
		"exp":   now + 300,
	})

	header := base64.RawURLEncoding.EncodeToString(headerJSON)
	payload := base64.RawURLEncoding.EncodeToString(payloadJSON)
	signingInput := header + "." + payload

	mac := hmac.New(sha256.New, []byte(jwtSecret))
	mac.Write([]byte(signingInput))
	sig := base64.RawURLEncoding.EncodeToString(mac.Sum(nil))

	return signingInput + "." + sig, nil
}

func validateServiceToken(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/health" {
			next.ServeHTTP(w, r)
			return
		}
		if r.Header.Get("X-Service-Token") != serviceAPIKey {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "invalid service token"})
			return
		}
		next.ServeHTTP(w, r)
	})
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(v)
}

func readBody(r *http.Request, v any) error {
	body, err := io.ReadAll(r.Body)
	if err != nil {
		return err
	}
	return json.Unmarshal(body, v)
}

// ─── External identity enrichment (demonstrates outbound traffic capture) ────

type IdentityProfile struct {
	Location string `json:"location"`
	Timezone string `json:"timezone"`
	Username string `json:"username"`
}

func enrichUserProfile(email string) (*IdentityProfile, error) {
	identityURL := os.Getenv("IDENTITY_API_URL")
	if identityURL == "" {
		identityURL = "https://jsonplaceholder.typicode.com/users"
	}

	client := &http.Client{Timeout: 5 * time.Second}

	// Use proxy if configured (Speedscale captures via SOCKS proxy)
	proxyURL := os.Getenv("SPEEDSCALE_PROXY")
	if proxyURL != "" {
		parsed, err := url.Parse(proxyURL)
		if err == nil {
			client.Transport = &http.Transport{Proxy: http.ProxyURL(parsed)}
		}
	}

	resp, err := client.Get(identityURL)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	var profiles []map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&profiles); err != nil || len(profiles) == 0 {
		return nil, fmt.Errorf("empty identity response")
	}

	// Pick a profile based on email hash
	idx := int(email[0]) % len(profiles)
	profile := profiles[idx]

	addr, _ := profile["address"].(map[string]any)
	city, _ := addr["city"].(string)

	company, _ := profile["company"].(map[string]any)
	bs, _ := company["bs"].(string)

	return &IdentityProfile{
		Location: city,
		Timezone: strings.ReplaceAll(bs, " ", "_"),
		Username: profile["username"].(string),
	}, nil
}

// ─── Handlers ─────────────────────────────────────────────────────────────────

func healthHandler(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]string{
		"status":    "healthy",
		"service":   "user-service",
		"timestamp": time.Now().UTC().Format(time.RFC3339),
	})
}

func createUserHandler(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Email   string  `json:"email"`
		Name    string  `json:"name"`
		Phone   string  `json:"phone"`
		Address Address `json:"address"`
		Tier    string  `json:"tier"`
	}
	if err := readBody(r, &input); err != nil || input.Email == "" || input.Name == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "email and name are required"})
		return
	}

	store.mu.Lock()
	defer store.mu.Unlock()

	if _, exists := store.emailIndex[input.Email]; exists {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "email already registered"})
		return
	}

	tier := input.Tier
	if tier == "" {
		tier = "free"
	}

	// Enrich profile asynchronously via external identity API
	enrichedProfile := &IdentityProfile{}
	go func() {
		p, err := enrichUserProfile(input.Email)
		if err == nil {
			_ = p // In production, would store this
		}
	}()

	user := &User{
		ID:        generateID("usr_"),
		Email:     input.Email,
		Name:      input.Name,
		Phone:     input.Phone,
		Address:   input.Address,
		Tier:      tier,
		CreatedAt: time.Now().UTC(),
		UpdatedAt: time.Now().UTC(),
	}
	_ = enrichedProfile

	store.users[user.ID] = user
	store.emailIndex[user.Email] = user.ID

	writeJSON(w, http.StatusCreated, user)
}

func getUserHandler(w http.ResponseWriter, r *http.Request) {
	parts := strings.Split(r.URL.Path, "/")
	userID := parts[len(parts)-1]

	store.mu.RLock()
	user, ok := store.users[userID]
	store.mu.RUnlock()

	if !ok {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "user not found", "id": userID})
		return
	}
	writeJSON(w, http.StatusOK, user)
}

func updateUserHandler(w http.ResponseWriter, r *http.Request) {
	parts := strings.Split(r.URL.Path, "/")
	userID := parts[len(parts)-1]

	store.mu.Lock()
	defer store.mu.Unlock()

	user, ok := store.users[userID]
	if !ok {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "user not found"})
		return
	}

	var updates map[string]any
	if err := readBody(r, &updates); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid body"})
		return
	}

	if name, ok := updates["name"].(string); ok {
		user.Name = name
	}
	if phone, ok := updates["phone"].(string); ok {
		user.Phone = phone
	}
	if tier, ok := updates["tier"].(string); ok {
		validTiers := map[string]bool{"free": true, "pro": true, "enterprise": true}
		if validTiers[tier] {
			user.Tier = tier
		}
	}
	user.UpdatedAt = time.Now().UTC()
	store.users[user.ID] = user

	writeJSON(w, http.StatusOK, user)
}

func loginHandler(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Email    string `json:"email"`
		Password string `json:"password"` // Not really validated (demo)
	}
	if err := readBody(r, &input); err != nil || input.Email == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "email and password required"})
		return
	}

	store.mu.Lock()
	defer store.mu.Unlock()

	userID, exists := store.emailIndex[input.Email]
	if !exists {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "invalid credentials"})
		return
	}

	// Enrich via external API on login (demonstrates outbound traffic)
	go func() {
		enrichUserProfile(input.Email)
	}()

	user := store.users[userID]
	accessToken, err := generateJWT(user.ID, user.Email, user.Tier)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "token generation failed"})
		return
	}
	refreshToken := generateToken()
	store.refreshTokens[refreshToken] = userID

	writeJSON(w, http.StatusOK, TokenPair{
		AccessToken:  accessToken,
		RefreshToken: refreshToken,
		ExpiresIn:    3600,
		UserID:       userID,
	})
}

func refreshHandler(w http.ResponseWriter, r *http.Request) {
	var input struct {
		RefreshToken string `json:"refreshToken"`
	}
	if err := readBody(r, &input); err != nil || input.RefreshToken == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "refreshToken required"})
		return
	}

	store.mu.Lock()
	defer store.mu.Unlock()

	userID, exists := store.refreshTokens[input.RefreshToken]
	if !exists {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "invalid or expired refresh token"})
		return
	}

	delete(store.refreshTokens, input.RefreshToken)
	user := store.users[userID]
	newAccess, err := generateJWT(user.ID, user.Email, user.Tier)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "token generation failed"})
		return
	}
	newRefresh := generateToken()
	store.refreshTokens[newRefresh] = userID

	writeJSON(w, http.StatusOK, TokenPair{
		AccessToken:  newAccess,
		RefreshToken: newRefresh,
		ExpiresIn:    3600,
		UserID:       userID,
	})
}

func listUsersHandler(w http.ResponseWriter, r *http.Request) {
	store.mu.RLock()
	defer store.mu.RUnlock()

	users := make([]*User, 0, len(store.users))
	for _, u := range store.users {
		users = append(users, u)
	}
	writeJSON(w, http.StatusOK, map[string]any{"users": users, "total": len(users)})
}

// ─── Router ───────────────────────────────────────────────────────────────────

func router(w http.ResponseWriter, r *http.Request) {
	path := r.URL.Path
	method := r.Method

	switch {
	case path == "/health" && method == http.MethodGet:
		healthHandler(w, r)
	case path == "/users" && method == http.MethodGet:
		listUsersHandler(w, r)
	case path == "/users" && method == http.MethodPost:
		createUserHandler(w, r)
	case strings.HasPrefix(path, "/users/") && method == http.MethodGet:
		getUserHandler(w, r)
	case strings.HasPrefix(path, "/users/") && method == http.MethodPut:
		updateUserHandler(w, r)
	case path == "/auth/login" && method == http.MethodPost:
		loginHandler(w, r)
	case path == "/auth/refresh" && method == http.MethodPost:
		refreshHandler(w, r)
	default:
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "not found"})
	}
}

// ─── Main ─────────────────────────────────────────────────────────────────────

func main() {
	port := os.Getenv("PORT")
	if port == "" {
		port = "3003"
	}

	// Seed demo users
	store.mu.Lock()
	for i, u := range []struct{ id, email, name, tier string }{
		{"usr_demo001", "alice@example.com", "Alice Johnson", "enterprise"},
		{"usr_demo002", "bob@example.com", "Bob Smith", "free"},
		{"usr_demo003", "carol@example.com", "Carol Williams", "pro"},
	} {
		user := &User{
			ID:    u.id,
			Email: u.email,
			Name:  u.name,
			Phone: fmt.Sprintf("+1-555-010%d", i+1),
			Address: Address{
				Line1:   fmt.Sprintf("%d Commerce St", (i+1)*100),
				City:    []string{"New York", "San Francisco", "Austin"}[i],
				State:   []string{"NY", "CA", "TX"}[i],
				Zip:     []string{"10001", "94102", "73301"}[i],
				Country: "US",
			},
			Tier:      u.tier,
			CreatedAt: time.Now().UTC().Add(-time.Duration(i*30) * 24 * time.Hour),
			UpdatedAt: time.Now().UTC(),
		}
		store.users[user.ID] = user
		store.emailIndex[user.Email] = user.ID
	}
	store.mu.Unlock()

	mux := http.NewServeMux()
	mux.HandleFunc("/", router)

	log.Printf("User Service running on port %s", port)
	if err := http.ListenAndServe(":"+port, validateServiceToken(mux)); err != nil {
		log.Fatal(err)
	}
}
