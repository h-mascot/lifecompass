'use client';

import { createContext, useContext, useEffect, useState, ReactNode } from 'react';
import { User, Session } from '@supabase/supabase-js';
import { getSupabase } from '@/lib/supabase/client';
import { useCompassStore } from '@/lib/store';
import { getProfile } from '@/lib/supabase/database';
import { hasLocalDataToMigrate } from '@/lib/migration/localToCloud';
import { MigrationModal } from '@/components/modals/MigrationModal';

interface AuthContextType {
  user: User | null;
  session: Session | null;
  isLoading: boolean;
  signUp: (email: string, password: string) => Promise<{ error: Error | null }>;
  signIn: (email: string, password: string) => Promise<{ error: Error | null }>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [showMigrationModal, setShowMigrationModal] = useState(false);

  const { setUser: setStoreUser, setIsGuest, loadFromCloud } = useCompassStore();

  useEffect(() => {
    let supabase: ReturnType<typeof getSupabase>;
    try {
      supabase = getSupabase();
    } catch (error) {
      console.error('Supabase client failed to initialize:', error);
      setIsLoading(false);
      return;
    }

    // Get initial session
    supabase.auth.getSession().then(async ({ data: { session } }) => {
      setSession(session);
      setUser(session?.user ?? null);

      if (session?.user) {
        // Load user profile and set in store
        const profile = await getProfile(session.user.id);
        if (profile) {
          setStoreUser(profile);
          setIsGuest(false);

          // Check if there's local data to migrate
          if (hasLocalDataToMigrate()) {
            setShowMigrationModal(true);
          } else {
            // Load reflections from cloud
            loadFromCloud();
          }
        }
      }

      setIsLoading(false);
    }).catch((error) => {
      console.error('Failed to restore auth session:', error);
      setIsLoading(false);
    });

    // Listen for auth changes
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange(async (event, session) => {
      setSession(session);
      setUser(session?.user ?? null);

      if (session?.user) {
        const profile = await getProfile(session.user.id);
        if (profile) {
          setStoreUser(profile);
          setIsGuest(false);

          // Check for local data on sign in
          if (event === 'SIGNED_IN' && hasLocalDataToMigrate()) {
            setShowMigrationModal(true);
          } else if (event === 'SIGNED_IN') {
            loadFromCloud();
          }
        }
      } else {
        setStoreUser(null);
        setIsGuest(true);
      }
    });

    return () => {
      subscription.unsubscribe();
    };
  }, [setStoreUser, setIsGuest, loadFromCloud]);

  const signUp = async (email: string, password: string) => {
    try {
      const supabase = getSupabase();
      const { error } = await supabase.auth.signUp({
        email,
        password,
      });
      return { error };
    } catch (error) {
      return { error: error instanceof Error ? error : new Error('Unable to reach the sign-in service') };
    }
  };

  const signIn = async (email: string, password: string) => {
    try {
      const supabase = getSupabase();
      const { error } = await supabase.auth.signInWithPassword({
        email,
        password,
      });
      return { error };
    } catch (error) {
      return { error: error instanceof Error ? error : new Error('Unable to reach the sign-in service') };
    }
  };

  const signOut = async () => {
    try {
      const supabase = getSupabase();
      await supabase.auth.signOut();
    } catch (error) {
      console.error('Sign out failed:', error);
    }
    // Explicitly clear local state
    setUser(null);
    setSession(null);
    setStoreUser(null);
    setIsGuest(true);
  };

  const handleMigrationComplete = () => {
    loadFromCloud();
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        session,
        isLoading,
        signUp,
        signIn,
        signOut,
      }}
    >
      {children}

      {/* Migration Modal - shown when user signs in with local data */}
      {user && (
        <MigrationModal
          isOpen={showMigrationModal}
          onClose={() => setShowMigrationModal(false)}
          userId={user.id}
          onMigrationComplete={handleMigrationComplete}
        />
      )}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
