'use client';

import { useState, useCallback } from 'react';

export type AgentLang = 'ru' | 'en' | 'he';
export type SkillId =
  | 'ask_anything'
  | 'email_to_rfq'
  | 'daily_digest'
  | 'quotation_draft'
  | 'claim_intake'
  | 'shipment_summary';

export interface DraftCard {
  riskLevel: 'read' | 'draft' | 'modify' | 'external';
  title: string;
  description: string;
  confirmUrl?: string;
  approvalRequired: boolean;
}

export interface AgentMessage {
  role: 'user' | 'agent';
  content: string;
  draftCards?: DraftCard[];
  needsClarification?: boolean;
}

export interface SkillDef {
  id: SkillId;
  label: Record<AgentLang, string>;
  description: Record<AgentLang, string>;
  requiredInputs: Array<{
    field: string;
    label: Record<AgentLang, string>;
    minLength?: number;
  }>;
}

export interface AgentIdentity {
  id: string;
  displayName: string;
  templateCode: string;
  allowedActions: SkillId[];
  autonomyMode: string;
  evaluationState: string;
  requiredEvaluation: boolean;
}

interface InvokePayload {
  skillId: SkillId;
  lang: AgentLang;
  aiEmployeeId?: string;
  emailThreadText?: string;
  rfqId?: string;
  shipmentId?: string;
  companyName?: string;
  userMessage?: string;
}

export function useAgent(lang: AgentLang) {
  const [messages, setMessages] = useState<AgentMessage[]>([]);
  const [loading, setLoading] = useState(false);
  const [skills, setSkills] = useState<SkillDef[]>([]);
  const [skillsLoaded, setSkillsLoaded] = useState(false);
  const [skillsError, setSkillsError] = useState<string | null>(null);
  const [skillsLoading, setSkillsLoading] = useState(false);
  const [identities, setIdentities] = useState<AgentIdentity[]>([]);

  const loadSkills = useCallback(async () => {
    if (skillsLoaded) return;
    setSkillsLoading(true);
    setSkillsError(null);
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 8000);
      const [res, identitiesRes] = await Promise.all([
        fetch('/api/proxy/ai/agent?path=skills', { signal: controller.signal }),
        fetch('/api/proxy/ai/agent?path=employees', { signal: controller.signal }),
      ]);
      clearTimeout(timeout);
      if (res.ok) {
        const data = await res.json() as SkillDef[];
        setSkills(data);
        if (identitiesRes.ok) {
          setIdentities(await identitiesRes.json() as AgentIdentity[]);
        } else {
          setIdentities([]);
        }
        setSkillsLoaded(true);
      } else {
        setSkillsError(res.status === 503 ? 'AI service unavailable' : `Error ${res.status}`);
      }
    } catch (e) {
      setSkillsError(e instanceof DOMException && e.name === 'AbortError' ? 'Request timeout' : 'Connection failed');
    } finally {
      setSkillsLoading(false);
    }
  }, [skillsLoaded]);

  const invoke = useCallback(async (payload: InvokePayload) => {
    const userMsg: AgentMessage = {
      role: 'user',
      content: payload.userMessage ?? payload.emailThreadText?.slice(0, 100) ?? payload.skillId,
    };
    setMessages((prev) => [...prev, userMsg]);
    setLoading(true);

    try {
      const res = await fetch('/api/proxy/ai/agent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, lang }),
      });
      const data = await res.json() as {
        message: string;
        draftCards?: DraftCard[];
        needsClarification?: boolean;
      };

      const agentMsg: AgentMessage = {
        role: 'agent',
        content: data.message ?? '',
        draftCards: data.draftCards ?? [],
        needsClarification: data.needsClarification,
      };
      setMessages((prev) => [...prev, agentMsg]);
    } catch {
      setMessages((prev) => [
        ...prev,
        { role: 'agent', content: 'Could not reach AI agent. Please try again.' },
      ]);
    } finally {
      setLoading(false);
    }
  }, [lang]);

  const reset = useCallback(() => {
    setMessages([]);
  }, []);

  const retrySkills = useCallback(() => {
    setSkillsLoaded(false);
    setSkillsError(null);
  }, []);

  return { messages, loading, skills, identities, skillsError, skillsLoading, invoke, loadSkills, retrySkills, reset };
}
