CREATE TABLE IF NOT EXISTS users (
  id BIGSERIAL PRIMARY KEY,
  full_name VARCHAR(100) NOT NULL,
  email VARCHAR(254) NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  email_verified BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS pending_signups (
  email VARCHAR(254) PRIMARY KEY,
  full_name VARCHAR(100) NOT NULL,
  password_hash TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS pending_signups_expiry_idx ON pending_signups (expires_at);

-- Persistent teacher-created meetings and shareable invite codes.
CREATE TABLE IF NOT EXISTS meetings (
  id BIGSERIAL PRIMARY KEY,
  owner_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title VARCHAR(150) NOT NULL,
  join_code VARCHAR(32) NOT NULL UNIQUE,
  scheduled_at TIMESTAMPTZ NOT NULL,
  duration_minutes INTEGER NOT NULL DEFAULT 45 CHECK (duration_minutes BETWEEN 5 AND 360),
  expected_students INTEGER NOT NULL DEFAULT 30 CHECK (expected_students BETWEEN 1 AND 1000),
  status VARCHAR(20) NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','live','ended')),
  started_at TIMESTAMPTZ,
  ended_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS meetings_owner_idx ON meetings(owner_id);
CREATE INDEX IF NOT EXISTS meetings_scheduled_idx ON meetings(scheduled_at);

-- Recorded classroom sessions and teacher whiteboard exports.
CREATE TABLE IF NOT EXISTS meeting_recordings (
  id BIGSERIAL PRIMARY KEY,
  meeting_code VARCHAR(32) NOT NULL,
  owner_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  egress_id VARCHAR(128),
  object_key TEXT NOT NULL,
  public_url TEXT,
  status VARCHAR(20) NOT NULL DEFAULT 'processing',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS meeting_recordings_owner_idx ON meeting_recordings(owner_id);
CREATE TABLE IF NOT EXISTS whiteboard_exports (
  id BIGSERIAL PRIMARY KEY,
  meeting_code VARCHAR(32) NOT NULL,
  owner_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  file_path TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Safe upgrades for databases created before actual class timestamps were tracked.
ALTER TABLE meetings ADD COLUMN IF NOT EXISTS started_at TIMESTAMPTZ;
ALTER TABLE meetings ADD COLUMN IF NOT EXISTS ended_at TIMESTAMPTZ;


-- Durable class chat history (available to late joiners).
CREATE TABLE IF NOT EXISTS meeting_chat_messages (
  id BIGSERIAL PRIMARY KEY,
  meeting_code VARCHAR(32) NOT NULL,
  sender_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sender_name VARCHAR(100) NOT NULL,
  message TEXT NOT NULL CHECK (char_length(message) <= 2000),
  sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS meeting_chat_history_idx ON meeting_chat_messages(meeting_code, sent_at, id);


-- Distinct participant identities that joined each class (for completed-session attendance counts).
CREATE TABLE IF NOT EXISTS meeting_participant_attendance (
  id BIGSERIAL PRIMARY KEY,
  meeting_code VARCHAR(32) NOT NULL,
  participant_identity VARCHAR(128) NOT NULL,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (meeting_code, participant_identity)
);
CREATE INDEX IF NOT EXISTS meeting_participant_attendance_code_idx ON meeting_participant_attendance(meeting_code);


-- Password reset codes (forgot password). One active code per email.
CREATE TABLE IF NOT EXISTS password_resets (
  email VARCHAR(254) PRIMARY KEY,
  code_hash TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);


-- Waiting room (locked class) and live quiz / poll.
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_path TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_updated_at TIMESTAMPTZ;
ALTER TABLE meetings ADD COLUMN IF NOT EXISTS room_locked BOOLEAN NOT NULL DEFAULT FALSE;
CREATE TABLE IF NOT EXISTS meeting_join_requests (
  id BIGSERIAL PRIMARY KEY,
  meeting_code VARCHAR(32) NOT NULL,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_name VARCHAR(100) NOT NULL,
  status VARCHAR(12) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','ADMITTED','REJECTED')),
  requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  decided_at TIMESTAMPTZ,
  UNIQUE (meeting_code, user_id)
);
CREATE TABLE IF NOT EXISTS meeting_activities (
  id BIGSERIAL PRIMARY KEY,
  meeting_code VARCHAR(32) NOT NULL,
  kind VARCHAR(8) NOT NULL CHECK (kind IN ('poll','quiz')),
  question TEXT NOT NULL CHECK (char_length(question) <= 500),
  options JSONB NOT NULL,
  correct_index INTEGER,
  status VARCHAR(8) NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  closed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS meeting_activities_code_idx ON meeting_activities(meeting_code, created_at);
CREATE TABLE IF NOT EXISTS meeting_activity_responses (
  id BIGSERIAL PRIMARY KEY,
  activity_id BIGINT NOT NULL REFERENCES meeting_activities(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_name VARCHAR(100) NOT NULL,
  choice INTEGER NOT NULL,
  edited BOOLEAN NOT NULL DEFAULT FALSE,
  answered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (activity_id, user_id)
);
