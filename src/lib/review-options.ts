export const sources = {
  slack: "Slack",
  chat: "Chat logs",
  memory: "Memory index",
  performance: "Company performance",
  coaching: "Coaching conversations",
  goals: "Written goals",
  achievements: "Achievements",
};
export const performanceQuestions = [
  {
    id: "delivery",
    type: "textarea",
    title: "Delivery",
    prompt: "Which promised outcomes did this agent deliver?",
  },
  {
    id: "judgment",
    type: "textarea",
    title: "Judgment",
    prompt: "When did the agent make a good call or need intervention?",
  },
  {
    id: "reliability",
    type: "rating",
    title: "Reliability",
    prompt: "How reliably did it follow through, from 1 to 10?",
  },
  {
    id: "mandate",
    type: "textarea",
    title: "Next mandate",
    prompt: "What should change in its responsibilities next year?",
  },
] as const;
export type Assessment = {
  id: string;
  year: number;
  review_id: string | null;
  agent_name: string | null;
  author: string;
  independent: boolean;
  question_id: string;
  area_id: string | null;
  answer: unknown;
  reasoning: string;
  revision: number;
  revises: string | null;
  citations: {
    source: keyof typeof sources;
    reference: string;
    excerpt: string;
  }[];
  built_in: boolean;
};
export type ReviewData = {
  contexts: {
    year: number;
    question_id: string;
    area_id: string | null;
    context: string;
  }[];
  assessments: Assessment[];
  performance: {
    agent_name: string;
    year: number;
    answers: Record<string, string | number>;
  }[];
  sources: { source: keyof typeof sources; enabled: boolean }[];
  evidence: { source: keyof typeof sources; year: number; excerpt: string }[];
};
