package telegram

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"sync"
	"time"
)

// StateFile is the bridge's own file in the data directory, mode 0600. The
// bot token and the chat id stay in config.json where the weekly report and
// the alerts have always read them (ADR-024); this holds what the bridge
// learns as it runs, so a restart neither replays old updates nor forgets
// which message belongs to which session.
const StateFile = "telegram.json"

// maxRefs bounds the messages remembered. A reply to a message older than
// the last few hundred is answered with "I no longer know which session that
// was", which is better than a file that grows for ever.
const maxRefs = 400

// Ref is what one message the bot sent is about.
type Ref struct {
	MessageID      int64  `json:"message_id"`
	SessionID      string `json:"session_id,omitempty"`
	GroupChat      int64  `json:"group_chat,omitempty"`
	ThreadID       int64  `json:"thread_id,omitempty"`
	ProjectBinding string `json:"project_binding,omitempty"`
	QuestionText   bool   `json:"question_text,omitempty"`
	QuestionClosed bool   `json:"question_closed,omitempty"`
	// SessionTitle identifies the selected session in the holder's result.
	SessionTitle string `json:"session_title,omitempty"`
	// PromptID is the permission prompt an Approve or Deny under the message
	// answers; empty when it has no such buttons.
	PromptID string `json:"prompt_id,omitempty"`
	// Kind is what the message is: "alert", "reply", "stop" (a /stop
	// confirmation), "new" (a /new waiting for confirmation), "list".
	Kind string `json:"kind,omitempty"`
	At   int64  `json:"at"`
	// Module is the private module a "module" message came from; Buttons
	// its buttons' labels by id, Order their ids top to bottom; Chosen the
	// button pressed, whose "✓ <label>" the message now shows; Answers how
	// many answers it has had. Kept in telegram.json, so a module may edit
	// or reply under its message after a restart (ADR-076, amended
	// 2026-10-22).
	Module  string            `json:"module,omitempty"`
	Buttons map[string]string `json:"buttons,omitempty"`
	Order   []string          `json:"order,omitempty"`
	Chosen  string            `json:"chosen,omitempty"`
	Answers int               `json:"answers,omitempty"`

	// One bot for several computers (hub.go, ADR-047 amended 2026-11-27).
	// On the holder, a "hub" message posted for another computer: Machine
	// is that computer's device id here, MachineName its name, Remote the
	// id that computer gave the message, Actions its buttons' actions by
	// index (the callback data is "h:<index>"), and HubReply that a reply
	// to it is carried back. On a computer that sends through a holder,
	// Remote is the id of a message it handed over (MessageID 0): what a
	// press coming back is about.
	Remote      string   `json:"remote,omitempty"`
	Machine     string   `json:"machine,omitempty"`
	MachineName string   `json:"machine_name,omitempty"`
	Actions     []string `json:"actions,omitempty"`
	HubReply    bool     `json:"hub_reply,omitempty"`
	HubDevice   string   `json:"hub_device,omitempty"`
}

// State is the bridge's persisted state.
type State struct {
	AlfredPaused              bool                          `json:"alfred_paused,omitempty"`
	AlfredSession             *alfredSession                `json:"alfred_session,omitempty"`
	AlfredRequests            map[string]alfredPrivateRoute `json:"alfred_requests,omitempty"`
	AlfredAlbumAliases        map[string]string             `json:"alfred_album_aliases,omitempty"`
	AlfredTurns               map[string]alfredRemoteTurn   `json:"alfred_turns,omitempty"`
	AlfredMissed              []alfredMissedTask            `json:"alfred_missed,omitempty"`
	AlfredMissedOverflow      int                           `json:"alfred_missed_overflow,omitempty"`
	AlfredMissedOverflowShown int                           `json:"alfred_missed_overflow_shown,omitempty"`
	// BotID and BotUsername are the bot the stored token belongs to, from
	// getMe; empty until a token was checked.
	BotID       int64  `json:"bot_id,omitempty"`
	BotUsername string `json:"bot_username,omitempty"`
	// ChatName is the paired chat as the Settings screen names it; ChatID is
	// the chat it was read from, so a chat id typed by hand (before pairing
	// existed) is told apart from a paired one.
	ChatName string `json:"chat_name,omitempty"`
	ChatID   string `json:"chat_id,omitempty"`
	PairedAt int64  `json:"paired_at,omitempty"`
	// ReplyMenu is the bot's own standing keyboard message, replaced only
	// when the paired chat returns from composing a task or requests /menu.
	ReplyMenu          int64                   `json:"reply_menu,omitempty"`
	ReplyMenuSuspended bool                    `json:"reply_menu_suspended,omitempty"`
	ReplyMenuUntil     int64                   `json:"reply_menu_until,omitempty"`
	ReplyMenuLayout    int                     `json:"reply_menu_layout,omitempty"`
	ReplyMenuIcon      string                  `json:"reply_menu_icon,omitempty"`
	LastMiniSession    *Ref                    `json:"last_mini_session,omitempty"`
	Projects           map[string]projectTopic `json:"project_topics,omitempty"`
	// Offset is the next update to read; everything below it was handled.
	Offset int64 `json:"offset,omitempty"`
	Refs   []Ref `json:"refs,omitempty"`
	// Muted sessions send nothing to Telegram; MuteAll silences every one.
	Muted   map[string]int64 `json:"muted,omitempty"`
	MuteAll bool             `json:"mute_all,omitempty"`
	// OffNoteAt is when a reply or command last got the one line that says
	// two-way chat is off, so it is said at most once a day. The JSON name is
	// from when the line said it was a Premium feature (until 2026-11-27).
	OffNoteAt int64 `json:"premium_note_at,omitempty"`
	// ModulePins is the one message each private module has pinned in the
	// chat, by module id (ADR-076, amended 2026-10-22).
	ModulePins map[string]int64 `json:"module_pins,omitempty"`
	// ForwardReply is the forward picker's *Reply here* switch, as the
	// owner last left it (ADR-081); off until turned on.
	ForwardReply bool `json:"forward_reply,omitempty"`
	// Carries are the other computers that post through this machine's
	// bot, by their device id here: their name and when they last did
	// (hub.go). MovedTo is set when the bot was handed to another computer:
	// its name and when, so Settings says where the bot went.
	Carries map[string]Carried `json:"carries,omitempty"`
	MovedTo *Moved             `json:"moved_to,omitempty"`
}

// Carried is a computer that posts through this machine's bot.
type Carried struct {
	Name   string `json:"name"`
	LastAt int64  `json:"last_at"`
}

// Moved is where this machine's bot went.
type Moved struct {
	Name string `json:"name"`
	At   int64  `json:"at"`
}

// Store keeps State in memory and on disk. Safe for concurrent use.
type Store struct {
	path  string
	mu    sync.Mutex
	st    State
	nexus *sql.DB
}

// OpenStore reads dir's state file; a missing or unreadable one is an empty
// state (the bridge relearns everything it holds).
func OpenStore(dir string) *Store {
	s := &Store{path: filepath.Join(dir, StateFile)}
	if b, err := os.ReadFile(s.path); err == nil {
		_ = json.Unmarshal(b, &s.st)
	}
	return s
}

// OpenNexus imports legacy file bindings once. When the holder has a
// database, SQLite owns the bindings and the file keeps the bot's cursor.
func (s *Store) OpenNexus(ctx context.Context, db *sql.DB) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	legacy, err := json.Marshal(s.st.Projects)
	if err != nil {
		return err
	}
	if _, err := db.ExecContext(ctx, `INSERT INTO telegram_nexus (id, topics) VALUES (1, ?) ON CONFLICT(id) DO NOTHING`, string(legacy)); err != nil {
		return err
	}
	var encoded string
	if err := db.QueryRowContext(ctx, `SELECT topics FROM telegram_nexus WHERE id = 1`).Scan(&encoded); err != nil {
		return err
	}
	var topics map[string]projectTopic
	if err := json.Unmarshal([]byte(encoded), &topics); err != nil {
		return err
	}
	s.nexus, s.st.Projects = db, topics
	return nil
}

func (s *Store) saveNexus(topics map[string]projectTopic) error {
	encoded, err := json.Marshal(topics)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_, err = s.nexus.ExecContext(ctx, `UPDATE telegram_nexus SET topics = ? WHERE id = 1`, string(encoded))
	return err
}

func (s *Store) nexusDB() *sql.DB {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.nexus
}

// Get returns a copy of the state.
func (s *Store) Get() State {
	s.mu.Lock()
	defer s.mu.Unlock()
	cp := s.st
	cp.AlfredRequests = maps.Clone(s.st.AlfredRequests)
	cp.AlfredAlbumAliases = maps.Clone(s.st.AlfredAlbumAliases)
	cp.AlfredTurns = maps.Clone(s.st.AlfredTurns)
	cp.AlfredMissed = append([]alfredMissedTask(nil), s.st.AlfredMissed...)
	if chosen := cp.LastMiniSession; chosen != nil {
		ref := *chosen
		cp.LastMiniSession = &ref
	}
	cp.Refs = append([]Ref(nil), s.st.Refs...)
	cp.Projects = cloneProjectTopics(s.st.Projects)
	cp.Muted = make(map[string]int64, len(s.st.Muted))
	for k, v := range s.st.Muted {
		cp.Muted[k] = v
	}
	if s.st.Carries != nil {
		cp.Carries = make(map[string]Carried, len(s.st.Carries))
		for k, v := range s.st.Carries {
			cp.Carries[k] = v
		}
	}
	if s.st.MovedTo != nil {
		m := *s.st.MovedTo
		cp.MovedTo = &m
	}
	if s.st.ModulePins != nil {
		cp.ModulePins = make(map[string]int64, len(s.st.ModulePins))
		for k, v := range s.st.ModulePins {
			cp.ModulePins[k] = v
		}
	}
	return cp
}

// Update changes the state and writes it.
func (s *Store) Update(f func(*State)) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	previousProjects := s.st.Projects
	f(&s.st)
	if s.nexus != nil && previousProjects != nil && s.st.Projects == nil {
		if err := s.saveNexus(nil); err != nil {
			s.st.Projects = previousProjects
			return err
		}
	}
	if n := len(s.st.Refs); n > maxRefs {
		s.st.Refs = append([]Ref(nil), s.st.Refs[n-maxRefs:]...)
	}
	return s.writeLocked()
}

func (s *Store) writeLocked() error {
	state := s.st
	if s.nexus != nil {
		state.Projects = nil
	}
	b, err := json.MarshalIndent(state, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(s.path), 0o700); err != nil {
		return err
	}
	tmp := s.path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	if err := os.Rename(tmp, s.path); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return nil
}

// Reset forgets everything: a new bot, or the bridge switched off.
func (s *Store) Reset() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.nexus != nil {
		if err := s.saveNexus(nil); err != nil {
			return err
		}
	}
	s.st = State{}
	if err := os.Remove(s.path); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	return nil
}

// Remember records what a sent message is about: one sent here (MessageID),
// or one handed to the holder (Remote).
func (s *Store) Remember(r Ref) {
	if r.MessageID == 0 && r.Remote == "" {
		return
	}
	if r.At == 0 {
		r.At = time.Now().UnixMilli()
	}
	_ = s.Update(func(st *State) { st.Refs = append(st.Refs, r) })
}

// Lookup finds what a sent message is about.
func (s *Store) Lookup(messageID int64) (Ref, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i := len(s.st.Refs) - 1; i >= 0; i-- {
		if s.st.Refs[i].MessageID == messageID && s.st.Refs[i].GroupChat == 0 {
			return s.st.Refs[i], true
		}
	}
	return Ref{}, false
}

func cloneProjectTopics(projects map[string]projectTopic) map[string]projectTopic {
	if projects == nil {
		return nil
	}
	copy := make(map[string]projectTopic, len(projects))
	for key, project := range projects {
		project.Workers = maps.Clone(project.Workers)
		copy[key] = project
	}
	return copy
}

func (s *Store) updateProjects(change func(map[string]projectTopic) error) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	previous := s.st.Projects
	projects := cloneProjectTopics(previous)
	if projects == nil {
		projects = make(map[string]projectTopic)
	}
	if err := change(projects); err != nil {
		return err
	}
	if s.nexus != nil {
		if err := s.saveNexus(projects); err != nil {
			return err
		}
		s.st.Projects = projects
		return nil
	}
	s.st.Projects = projects
	if err := s.writeLocked(); err != nil {
		s.st.Projects = previous
		return err
	}
	return nil
}

func (s *Store) projectReply(chat, thread, message int64) string {
	ref, _ := s.projectRef(chat, thread, message)
	return ref.SessionID
}

func (s *Store) projectRef(chat, thread, message int64) (Ref, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i := len(s.st.Refs) - 1; i >= 0; i-- {
		ref := s.st.Refs[i]
		if ref.GroupChat == chat && ref.ThreadID == thread && ref.MessageID == message {
			return ref, true
		}
	}
	return Ref{}, false
}

func (s *Store) finishQuestion(ref Ref) {
	_ = s.Update(func(st *State) {
		for i := len(st.Refs) - 1; i >= 0; i-- {
			r := &st.Refs[i]
			if r.MessageID == ref.MessageID && r.GroupChat == ref.GroupChat && r.ThreadID == ref.ThreadID &&
				r.Remote == ref.Remote && r.SessionID == ref.SessionID {
				r.PromptID, r.QuestionClosed, r.Actions = "", true, nil
				break
			}
		}
	})
}

// UpdateRef changes the latest record of a sent message and writes it; false
// when no such message is remembered.
func (s *Store) UpdateRef(messageID int64, f func(*Ref)) bool {
	found := false
	_ = s.Update(func(st *State) {
		for i := len(st.Refs) - 1; i >= 0; i-- {
			if st.Refs[i].MessageID == messageID && st.Refs[i].GroupChat == 0 {
				f(&st.Refs[i])
				found = true
				return
			}
		}
	})
	return found
}

// NextAnswer counts one more answer to a sent message and returns the count.
func (s *Store) NextAnswer(messageID int64) int {
	n := 1
	_ = s.Update(func(st *State) {
		for i := len(st.Refs) - 1; i >= 0; i-- {
			if st.Refs[i].MessageID == messageID && st.Refs[i].GroupChat == 0 {
				st.Refs[i].Answers++
				n = st.Refs[i].Answers
				return
			}
		}
	})
	return n
}

// LookupRemote finds a message by the id it was handed over under: on a
// computer that sends through a holder, machine is "" and remote the id this
// machine gave it; on the holder, machine is the sender's device id here.
func (s *Store) LookupRemote(machine, remote string) (Ref, bool) {
	if remote == "" {
		return Ref{}, false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for i := len(s.st.Refs) - 1; i >= 0; i-- {
		if r := s.st.Refs[i]; r.Remote == remote && (r.Machine == machine || (r.HubDevice != "" && r.HubDevice == machine)) {
			return r, true
		}
	}
	return Ref{}, false
}

// IsMuted reports whether a session sends nothing.
func (s *Store) IsMuted(sessionID string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.st.MuteAll {
		return true
	}
	_, ok := s.st.Muted[sessionID]
	return ok
}
