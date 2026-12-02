-- ============================================================================
-- Schema Inicial: Plataforma de Descobriment, Investigació i Comunitat Musical
-- PostgreSQL + pgvector (Supabase-ready)
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- 1. Jerarquia de Gèneres (Layer 1) i Subgèneres (Layer 2)
CREATE TABLE IF NOT EXISTS genres (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    parent_id TEXT REFERENCES genres(id) ON DELETE CASCADE, -- NULL si és Layer 1
    layer SMALLINT NOT NULL CHECK (layer IN (1, 2)),
    color_hex CHAR(7) NOT NULL,
    center_x DOUBLE PRECISION NOT NULL,
    center_y DOUBLE PRECISION NOT NULL,
    spread_radius DOUBLE PRECISION NOT NULL DEFAULT 180.0,
    description TEXT
);

-- 2. Artistes i Grups (Layer 3)
CREATE TABLE IF NOT EXISTS artists (
    mbid TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    bio TEXT,
    origin_country TEXT,
    formed_year INTEGER,
    primary_genre_id TEXT REFERENCES genres(id),
    primary_subgenre_id TEXT REFERENCES genres(id),
    coord_x DOUBLE PRECISION NOT NULL,
    coord_y DOUBLE PRECISION NOT NULL,
    genre_vector vector(15) NOT NULL,
    bpm_avg DOUBLE PRECISION,
    energy_avg DOUBLE PRECISION,
    popularity INTEGER DEFAULT 50
);

-- 3. Cançons / Pistes Individuals (Layer 4)
CREATE TABLE IF NOT EXISTS tracks (
    mbid TEXT PRIMARY KEY,
    artist_mbid TEXT NOT NULL REFERENCES artists(mbid) ON DELETE CASCADE,
    title TEXT NOT NULL,
    album TEXT NOT NULL,
    year INTEGER NOT NULL,
    primary_genre_id TEXT REFERENCES genres(id),
    primary_subgenre_id TEXT REFERENCES genres(id),
    credits_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    coord_x DOUBLE PRECISION NOT NULL,
    coord_y DOUBLE PRECISION NOT NULL,
    genre_vector vector(15) NOT NULL,
    bpm DOUBLE PRECISION,
    energy DOUBLE PRECISION
);

-- 4. Teranyina de Similitud entre Artistes (Layer 3)
CREATE TABLE IF NOT EXISTS artist_edges (
    source_mbid TEXT NOT NULL REFERENCES artists(mbid) ON DELETE CASCADE,
    target_mbid TEXT NOT NULL REFERENCES artists(mbid) ON DELETE CASCADE,
    weight DOUBLE PRECISION NOT NULL CHECK (weight >= 0.0 AND weight <= 1.0),
    shared_listeners INTEGER DEFAULT 0,
    PRIMARY KEY (source_mbid, target_mbid)
);

-- 5. Perfils d'Usuari i Ubicació d'Avatar
CREATE TABLE IF NOT EXISTS profiles (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    username TEXT UNIQUE NOT NULL,
    display_name TEXT,
    email TEXT,
    location TEXT,
    bio TEXT,
    pronouns TEXT,
    avatar_config JSONB NOT NULL DEFAULT '{"bg":"#FAF2D8","fg":"#4E4E4E","badge":"vinil","noteStyle":"eighth"}'::jsonb,
    ui_theme JSONB NOT NULL DEFAULT '{"accent":"#FAF2D8","surface":"#2A2A2A","bg":"#121212"}'::jsonb,
    pos_x DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    pos_y DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    taste_vector vector(15),
    karma_by_genre JSONB NOT NULL DEFAULT '{}'::jsonb,
    privacy_settings JSONB NOT NULL DEFAULT '{"show_my_avatar":true,"see_other_avatars":true}'::jsonb,
    featured_tracks TEXT[] DEFAULT '{}',
    watchlist_tracks TEXT[] DEFAULT '{}',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 6. Reviews, Notes de Producció i Propostes d'Etiquetes (Sistema Anti-Trolls)
CREATE TABLE IF NOT EXISTS reviews (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    target_mbid TEXT NOT NULL,
    target_type TEXT NOT NULL CHECK (target_type IN ('artist', 'track')),
    rating SMALLINT NOT NULL CHECK (rating BETWEEN 1 AND 5),
    proposed_tags TEXT[] NOT NULL DEFAULT '{}',
    content TEXT NOT NULL,
    production_notes TEXT,
    is_verified BOOLEAN NOT NULL DEFAULT FALSE,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('verified', 'quarantined', 'pending')),
    vector_distance DOUBLE PRECISION,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 7. Seguits i Seguidors
CREATE TABLE IF NOT EXISTS follows (
    follower_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    following_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (follower_id, following_id)
);

-- 8. Xat Comunitari Contextual
CREATE TABLE IF NOT EXISTS messages (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    sender_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    receiver_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    content TEXT NOT NULL,
    context_track_mbid TEXT REFERENCES tracks(mbid) ON DELETE SET NULL,
    context_artist_mbid TEXT REFERENCES artists(mbid) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 9. Fòrum de la comunitat
CREATE TABLE IF NOT EXISTS forum_posts (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    author_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    category TEXT NOT NULL CHECK (category IN ('Cançons', 'Artistes', 'Àlbums', 'Història', 'Descobriments')),
    title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 160),
    content TEXT NOT NULL CHECK (char_length(content) BETWEEN 1 AND 5000),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS forum_comments (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    post_id UUID NOT NULL REFERENCES forum_posts(id) ON DELETE CASCADE,
    author_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    content TEXT NOT NULL CHECK (char_length(content) BETWEEN 1 AND 3000),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS forum_votes (
    post_id UUID NOT NULL REFERENCES forum_posts(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    PRIMARY KEY (post_id, user_id)
);

-- Índexs vectorials per a Afinitat (mínima distància) i Contrast (màxima distància)
CREATE INDEX IF NOT EXISTS idx_profiles_taste_vector ON profiles USING ivfflat (taste_vector vector_cosine_ops) WITH (lists = 10);
CREATE INDEX IF NOT EXISTS idx_artists_genre_vector ON artists USING ivfflat (genre_vector vector_cosine_ops) WITH (lists = 10);
CREATE INDEX IF NOT EXISTS idx_tracks_genre_vector ON tracks USING ivfflat (genre_vector vector_cosine_ops) WITH (lists = 10);
