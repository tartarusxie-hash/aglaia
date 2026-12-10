import { apiRequest } from "./account-client";
import type { User } from "./account-client";

export type CommunityProfile = Omit<User, "email"> & { email?: string };
export type CommunityUser = CommunityProfile & {
  post_count: number;
  follower_count: number;
  following_count: number;
  is_self: boolean;
  is_following: boolean;
};
export type CommunityComment = {
  id: string;
  author_id: string;
  body: string;
  created_at: string;
  author: CommunityProfile;
};
export type Post = {
  id: string;
  author_id: string;
  kind: "work" | "discussion";
  title: string;
  body: string;
  image_url: string;
  tags: string[];
  created_at: string;
  like_count: number;
  favorite_count: number;
  liked: boolean;
  favorited: boolean;
  author: CommunityProfile;
  comments: CommunityComment[];
};
export type ConversationSummary = {
  id: string;
  other_user: CommunityProfile;
  last_message: Message | null;
  unread_count: number;
  updated_at: string;
};
export type Message = {
  id: string;
  sender_id: string;
  body: string;
  created_at: string;
  read_at: string | null;
};
export type Activity = {
  posts: Post[];
  likes: Post[];
  favorites: Post[];
  following: CommunityUser[];
  followers: CommunityUser[];
};

const json = (body: unknown, method = "POST"): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

export type PageInfo = { page: number; limit: number; total: number };
export const getFeedPage = (kind: "all" | "work" | "discussion" = "all", page = 1, limit = 20) =>
  apiRequest<{ posts: Post[] } & PageInfo>(`/api/community/feed?kind=${kind}&page=${page}&limit=${limit}`);
export const getFeed = (kind: "all" | "work" | "discussion" = "all") => getFeedPage(kind).then((r) => r.posts);

export const getPeoplePage = (page = 1, limit = 20) =>
  apiRequest<{ people: CommunityUser[] } & PageInfo>(`/api/community/people?page=${page}&limit=${limit}`);
export const getPeople = () => getPeoplePage().then((r) => r.people);

export function createPost(data: { kind: "work" | "discussion"; title: string; body: string; tags: string; file?: File | null }) {
  const form = new FormData();
  form.append("kind", data.kind);
  form.append("title", data.title);
  form.append("body", data.body);
  form.append("tags", data.tags);
  if (data.file) form.append("file", data.file);
  return apiRequest<{ post: Post }>("/api/community/posts", { method: "POST", body: form }).then((r) => r.post);
}

export const togglePostReaction = (postId: string, action: "like" | "favorite") =>
  apiRequest<{ post: Post }>(`/api/community/posts/${encodeURIComponent(postId)}/${action}`, { method: "POST" }).then((r) => r.post);

export const addComment = (postId: string, body: string) =>
  apiRequest<{ post: Post }>(`/api/community/posts/${encodeURIComponent(postId)}/comments`, json({ body })).then((r) => r.post);

export const toggleFollow = (userId: string) =>
  apiRequest<{ following: boolean; person: CommunityUser }>(`/api/community/users/${encodeURIComponent(userId)}/follow`, { method: "POST" });
export const toggleBlock = (userId: string) =>
  apiRequest<{ ok: boolean; blocked: boolean }>(`/api/community/users/${encodeURIComponent(userId)}/block`, { method: "POST" });
export const reportContent = (target_type: "post" | "user", target_id: string, reason: string) =>
  apiRequest<{ ok: boolean }>("/api/community/reports", json({ target_type, target_id, reason }));

export const getConversations = () =>
  apiRequest<{ conversations: ConversationSummary[] }>("/api/community/conversations").then((r) => r.conversations);

export const startConversation = (userId: string) =>
  apiRequest<{ conversation: { id: string; other_user: User } }>("/api/community/conversations", json({ user_id: userId })).then((r) => r.conversation);

export const getMessages = (conversationId: string) =>
  apiRequest<{ conversation: { id: string; other_user: User }; messages: Message[] }>(`/api/community/conversations/${encodeURIComponent(conversationId)}/messages`);

export const sendMessage = (conversationId: string, body: string) =>
  apiRequest<{ conversation: { id: string; other_user: User }; messages: Message[] }>(`/api/community/conversations/${encodeURIComponent(conversationId)}/messages`, json({ body }));

export const getActivity = () => apiRequest<Activity>("/api/account/activity");
