import { NextResponse } from 'next/server';
import { auth } from '@clerk/nextjs/server';
import { prisma } from '../../../lib/prisma';
import { restoreChatSession } from '../../../lib/chatCompression';
import { checkRateLimit, getRateLimitHeaders } from '../../../lib/rateLimit';
import fs from 'fs';
import path from 'path';

export const dynamic = 'force-dynamic';

import { 
  classifyUserIntent, 
  getRecommendedTemperature, 
  getSystemPromptForRequest, 
  AGENT_PEDAGOGICAL_PROMPTS 
} from '../../../lib/pedagogy/socraticEngine';
import { buildEpistemicContextMessages } from '../../../lib/pedagogy/contextManager';

export const AGENT_SYSTEM_PROMPTS = AGENT_PEDAGOGICAL_PROMPTS;

// Style adaptation prompts for simulated personas
const CHATGPT_STYLE_PROMPT = `Respond with the characteristic clear, direct, and structured tone of ChatGPT (GPT-4o), employing tables, lists, and formatted explanations, but always maintain your identity as Lexino AI.`;
const CLAUDE_STYLE_PROMPT = `Respond with the characteristic tone of Claude: intellectually deep, analytical, polite, admitting limitations, excellent at coding and long-form analysis, but always maintain your identity as Lexino AI.`;

// In-memory cache for LAI model enablement configuration to avoid blocking synchronous disk I/O on every streaming request
let cachedLaiConfig: Record<string, boolean> = {
  'timetable-lai': true,
  'predict-lai': false,
  'explore-lais': true,
};
let lastConfigReadTime = 0;
const CONFIG_CACHE_TTL_MS = 30_000;

function getCachedLaiConfig(): Record<string, boolean> {
  const now = Date.now();
  if (now - lastConfigReadTime < CONFIG_CACHE_TTL_MS) {
    return cachedLaiConfig;
  }
  lastConfigReadTime = now;
  try {
    const configPath = path.join(process.cwd(), 'lai-config.json');
    if (fs.existsSync(configPath)) {
      cachedLaiConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    }
  } catch (_) {}
  return cachedLaiConfig;
}



function buildGroqBodyForModel(modelId: string, baseBody: Record<string, any>, safeMaxTokens: number) {
  const nextBody: Record<string, any> = {
    ...baseBody,
    model: modelId,
  };

  if (modelId === 'openai/gpt-oss-20b') {
    nextBody.max_tokens = Math.max(safeMaxTokens, 2048);
    nextBody.reasoning_effort = 'low';
  } else if (modelId === 'openai/gpt-oss-120b') {
    nextBody.max_tokens = Math.max(safeMaxTokens, 4096);
    nextBody.reasoning_effort = 'medium';
  } else {
    delete nextBody.reasoning_effort;
    nextBody.max_tokens = Math.max(safeMaxTokens, 2048);
  }

  return nextBody;
}

export async function POST(request: Request) {
  const { userId } = await auth();
  if (!userId) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  // Rate Limiting: 35 requests per minute per authenticated user (burst protection)
  const clientIp = request.headers.get('x-forwarded-for')?.split(',')[0].trim() || '127.0.0.1';
  const rateLimitResult = checkRateLimit(`chat:${userId || clientIp}`, 35, 60_000);
  if (!rateLimitResult.success) {
    return NextResponse.json(
      { error: 'rate_limit_exceeded', message: 'Too many chat requests. Please slow down and try again shortly.' },
      { status: 429, headers: getRateLimitHeaders(rateLimitResult) }
    );
  }

  try {
    const parsedBody = await request.json().catch(() => ({})) as Record<string, any>;
    const selectedModel = typeof parsedBody.selectedModel === 'string' && parsedBody.selectedModel.trim()
      ? parsedBody.selectedModel.trim()
      : 'llama-3.1-8b-instant';

    // Server-side deactivation check for LAI models (using in-memory cached config)
    const config = getCachedLaiConfig();

    if (selectedModel === 'timetable-ai' && config['timetable-lai'] === false) {
      return NextResponse.json({ error: 'The Timetable LAI is currently deactivated by the administrator for system maintenance.' }, { status: 403 });
    }
    if (selectedModel === 'predict-lai' && config['predict-lai'] === false) {
      return NextResponse.json({ error: 'The Predict LAI is currently deactivated by the administrator for system maintenance.' }, { status: 403 });
    }

    const maxTokens = Number(parsedBody.maxTokens);
    const safeMaxTokens = Number.isFinite(maxTokens) && maxTokens > 0 ? Math.min(Math.floor(maxTokens), 4096) : 2048;
    const content = typeof parsedBody.content === 'string' ? parsedBody.content.trim() : '';
    const sessionId = typeof parsedBody.sessionId === 'string' && parsedBody.sessionId.trim()
      ? parsedBody.sessionId.trim()
      : `session-${Date.now()}`;
    
    // Pedagogical intent classification & temperature tuning
    const userIntent = classifyUserIntent(content);
    const temperature = getRecommendedTemperature(userIntent);


    if (!content) {
      return NextResponse.json({ error: 'Message content is required.' }, { status: 400 });
    }

    // A. Check user limits and active cooldowns
    let userTier = 'FREE';
    let userCooldownUntil: Date | null = null;
    let messageCount = 0;

    let curUser: any = null;
    try {
      const { currentUser } = await import('@clerk/nextjs/server');
      curUser = await currentUser();
    } catch (_) {}

    const clerkTier = (curUser?.publicMetadata?.tier as string) || 'FREE';
    const clerkStatus = (curUser?.publicMetadata?.subscriptionStatus as string) || (clerkTier !== 'FREE' ? 'active' : 'inactive');
    const clerkExpiresAt = (curUser?.publicMetadata?.subscriptionExpiresAt as string) || null;

    let dbUser: any = null;

    if (process.env.DATABASE_URL) {
      try {
        dbUser = await prisma.user.findUnique({
          where: { id: userId },
        });

        if (!dbUser || (dbUser.tier === 'FREE' && clerkTier !== 'FREE')) {
          if (curUser) {
            const { syncCanonicalUser } = await import('@/lib/userAccount');
            dbUser = await syncCanonicalUser({
              id: userId,
              email: curUser.emailAddresses[0]?.emailAddress || '',
              name: `${curUser.firstName || ''} ${curUser.lastName || ''}`.trim() || curUser.username,
              avatarUrl: curUser.imageUrl,
              tier: clerkTier,
              subscriptionStatus: clerkStatus,
              subscriptionExpiresAt: clerkExpiresAt,
            });
          }
        }
      } catch (dbErr) {
        console.warn('⚠️ [Chat API] Database lookup warning:', dbErr);
      }
    }

    const effectiveUser = dbUser || {
      id: userId,
      tier: clerkTier,
      subscriptionStatus: clerkStatus,
      subscriptionExpiresAt: clerkExpiresAt ? new Date(clerkExpiresAt) : null,
    };

    const { getUserEntitlements, isModelAllowedForUser } = await import('@/lib/entitlements');
    const entitlements = getUserEntitlements(effectiveUser);
    userTier = entitlements.tier;

    // Enforce model lock server-side (cannot be bypassed by frontend payload)
    if (!isModelAllowedForUser(selectedModel, effectiveUser)) {
      return NextResponse.json({
        error: 'premium_model_locked',
        message: `The model '${selectedModel}' requires a ${selectedModel.includes('claude') ? 'Pro / Unlimited' : 'Student'} subscription. Please upgrade to unlock.`,
      }, { status: 403 });
    }

    if (dbUser && process.env.DATABASE_URL) {
      try {
        // If expired, auto-update database user record
        if (entitlements.isExpired && dbUser.tier !== 'FREE') {
          try {
            await prisma.user.update({
              where: { id: userId },
              data: {
                tier: 'FREE',
                subscriptionStatus: 'expired',
              },
            });
          } catch (_) {}
        }

        userCooldownUntil = dbUser.cooldownUntil;
        messageCount = dbUser.messageCountToday;

        if (userCooldownUntil && userCooldownUntil > new Date()) {
          return NextResponse.json({
            error: 'cooldown_active',
            cooldownUntil: userCooldownUntil.toISOString(),
            message: userTier === 'PRO'
              ? 'High traffic detected. Priority systems optimizing your stream.'
              : (userTier === 'STUDENT'
                ? 'Your premium stream quota is temporarily cooling down.'
                : 'Your neural stream has reached its free energy limit. Systems will recharge in 1 hour.')
          }, { status: 429 });
        }

        const now = new Date();
        const lastMsgAt = dbUser.lastMessageAt;
        const isDifferentDay = !lastMsgAt ||
          lastMsgAt.getUTCFullYear() !== now.getUTCFullYear() ||
          lastMsgAt.getUTCMonth() !== now.getUTCMonth() ||
          lastMsgAt.getUTCDate() !== now.getUTCDate();

        if (isDifferentDay) {
          messageCount = 0;
        }

        const limit = entitlements.dailyQueryLimit;
        if (messageCount >= limit) {
          const cooldownDuration = userTier === 'STUDENT' ? 30 * 60 * 1000 : 60 * 60 * 1000;
          const nextCooldown = new Date(Date.now() + cooldownDuration);
          
          await prisma.user.update({
            where: { id: userId },
            data: {
              cooldownUntil: nextCooldown,
              messageCountToday: 0,
            }
          });

          return NextResponse.json({
            error: 'cooldown_active',
            cooldownUntil: nextCooldown.toISOString(),
            message: userTier === 'PRO'
              ? 'High traffic detected. Priority systems optimizing your stream.'
              : (userTier === 'STUDENT'
                ? 'Your premium stream quota is temporarily cooling down.'
                : 'Your neural stream has reached its free energy limit. Systems will recharge in 1 hour.')
          }, { status: 429 });
        }
      } catch (limitErr) {
        console.error('Error during quota validation:', limitErr);
      }
    }

    const clientMessageId = typeof parsedBody.clientMessageId === 'string' && parsedBody.clientMessageId.trim()
      ? parsedBody.clientMessageId.trim()
      : null;

    // B. Sync User and Message to Database (concurrent safe writes & IDOR verification)
    if (process.env.DATABASE_URL) {
      try {
        // Verify session ownership strictly (prevent IDOR attacks)
        const existingSession = await prisma.chatSession.findUnique({
          where: { id: sessionId },
          select: { userId: true, storageState: true },
        });

        if (existingSession && existingSession.userId !== userId) {
          return NextResponse.json(
            { error: 'forbidden', message: 'You do not have permission to access or modify this chat session.' },
            { status: 403 }
          );
        }

        if (existingSession?.storageState === 'COMPRESSED') {
          await restoreChatSession(sessionId);
        }

        // Idempotency check: if message already processed, avoid duplicate DB write
        let isExistingMessage = false;
        if (clientMessageId) {
          const existingMsg = await prisma.message.findUnique({
            where: { id: clientMessageId },
            select: { id: true },
          });
          if (existingMsg) {
            isExistingMessage = true;
          }
        }

        if (!isExistingMessage) {
          // Strict foreign-key dependency order (User -> ChatSession -> Message) to prevent Postgres P2003 race condition under high concurrency
          await prisma.user.upsert({
            where: { id: userId },
            update: {
              messageCountToday: { increment: 1 },
              lastMessageAt: new Date(),
            },
            create: { id: userId, email: `${userId}@placeholder.clerk.accounts`, name: 'User', messageCountToday: 1, lastMessageAt: new Date() },
          });

          await prisma.chatSession.upsert({
            where: { id: sessionId },
            update: { updatedAt: new Date(), lastInteractionAt: new Date(), storageState: 'HOT' },
            create: { id: sessionId, userId, title: content.slice(0, 46) || 'New chat' },
          });

          await prisma.message.create({
            data: {
              id: clientMessageId || undefined,
              sessionId,
              userId,
              role: 'user',
              content,
            },
          });
        }
      } catch (dbErr) {
        console.error('Database write error (user message):', dbErr);
      }
    }

    // 2. Select LLM integration & Fallbacks
    let apiEndpoint = '';
    let apiHeaders: HeadersInit = {};
    let apiBody: any = {};
    let modelFormat: 'openai' | 'anthropic' = 'openai';

    const openaiKey = (process.env.OPENAI_API_KEY || '').trim();
    const anthropicKey = (process.env.ANTHROPIC_API_KEY || '').trim();
    const groqKey = (process.env.GROQ_API_KEY || '').trim();

    const activeAssistant = (typeof parsedBody.activeAssistant === 'string' && parsedBody.activeAssistant.trim())
      ? parsedBody.activeAssistant.trim()
      : (selectedModel === 'timetable-ai' ? 'timetable-lai' : 'default');

    let actualModel = selectedModel;
    let systemPrompt = getSystemPromptForRequest(activeAssistant, userIntent);

    if (activeAssistant === 'timetable-lai' || selectedModel === 'timetable-ai') {
      if (userTier === 'FREE') {
        return NextResponse.json({
          error: 'premium_locked',
          message: 'Timetable AI is a Student+ feature. Please upgrade to unlock.'
        }, { status: 403 });
      }
      apiEndpoint = 'https://api.groq.com/openai/v1/chat/completions';
      apiHeaders = {
        Authorization: `Bearer ${groqKey}`,
        'Content-Type': 'application/json',
      };
      actualModel = 'openai/gpt-oss-120b';
      systemPrompt = getSystemPromptForRequest('timetable-lai', userIntent);
      apiBody = {
        model: actualModel,
        max_tokens: 2048,
        stream: true,
        temperature,
      };
    } else if (selectedModel === 'gpt-4o') {
      if (userTier === 'FREE') {
        return NextResponse.json({
          error: 'premium_locked',
          message: 'ChatGPT (GPT-4o) is a Student+ feature. Please upgrade to unlock.'
        }, { status: 403 });
      }
      if (openaiKey) {
        apiEndpoint = 'https://api.openai.com/v1/chat/completions';
        apiHeaders = {
          Authorization: `Bearer ${openaiKey}`,
          'Content-Type': 'application/json',
        };
        apiBody = {
          model: 'gpt-4o',
          max_tokens: safeMaxTokens,
          stream: true,
          temperature,
        };
      } else {
        // Fallback to Groq GPT-OSS 120B
        apiEndpoint = 'https://api.groq.com/openai/v1/chat/completions';
        apiHeaders = {
          Authorization: `Bearer ${groqKey}`,
          'Content-Type': 'application/json',
        };
        actualModel = 'openai/gpt-oss-120b';
        systemPrompt = `${getSystemPromptForRequest('default', userIntent)}\n\n${CHATGPT_STYLE_PROMPT}`;
        apiBody = {
          model: actualModel,
          max_tokens: safeMaxTokens,
          stream: true,
          temperature,
        };
      }
    } else if (selectedModel === 'claude-3-5-sonnet') {
      if (userTier === 'FREE' || userTier === 'STUDENT') {
        return NextResponse.json({
          error: 'premium_locked',
          message: 'Claude 3.5 Sonnet is a Pro feature. Please upgrade to unlock.'
        }, { status: 403 });
      }
      if (anthropicKey) {
        apiEndpoint = 'https://api.anthropic.com/v1/messages';
        apiHeaders = {
          'x-api-key': anthropicKey,
          'anthropic-version': '2023-06-01',
          'Content-Type': 'application/json',
        };
        modelFormat = 'anthropic';
        apiBody = {
          model: 'claude-3-5-sonnet-20241022',
          max_tokens: safeMaxTokens,
          stream: true,
          temperature,
        };
      } else {
        // Fallback to Groq GPT-OSS 120B
        apiEndpoint = 'https://api.groq.com/openai/v1/chat/completions';
        apiHeaders = {
          Authorization: `Bearer ${groqKey}`,
          'Content-Type': 'application/json',
        };
        actualModel = 'openai/gpt-oss-120b';
        systemPrompt = `${getSystemPromptForRequest('default', userIntent)}\n\n${CLAUDE_STYLE_PROMPT}`;
        apiBody = {
          model: actualModel,
          max_tokens: safeMaxTokens,
          stream: true,
          temperature,
        };
      }
    } else {
      // Default to Groq active models
      apiEndpoint = 'https://api.groq.com/openai/v1/chat/completions';
      apiHeaders = {
        Authorization: `Bearer ${groqKey}`,
        'Content-Type': 'application/json',
      };
      if (selectedModel === 'llama-3.3-70b-versatile' || selectedModel === 'openai/gpt-oss-120b' || selectedModel === 'pro') {
        actualModel = 'openai/gpt-oss-120b';
      } else if (selectedModel === 'llama-3.1-8b-instant' || selectedModel === 'openai/gpt-oss-20b' || selectedModel === 'fast') {
        actualModel = 'openai/gpt-oss-20b';
      } else if (selectedModel === 'qwen/qwen3.8-27b' || selectedModel === 'qwen/qwen3.6-27b') {
        actualModel = 'qwen/qwen3.8-27b';
      } else {
        actualModel = 'openai/gpt-oss-20b';
      }
      systemPrompt = getSystemPromptForRequest(activeAssistant, userIntent);
      apiBody = {
        model: actualModel,
        max_tokens: safeMaxTokens,
        stream: true,
        temperature,
      };
    }

    // Build Epistemic Context Window (preserves session goal anchor & 10 recent turns)
    const rawHistory = Array.isArray(parsedBody.history) ? parsedBody.history : [];
    const epistemicContext = buildEpistemicContextMessages(
      rawHistory,
      content,
      systemPrompt,
      10
    );

    if (modelFormat === 'openai') {
      apiBody.messages = epistemicContext.messages;
      apiBody.temperature = temperature;
    } else {
      // Anthropic does not support "system" in message history, it requires it in a top-level parameter
      apiBody.system = epistemicContext.consolidatedSystemPrompt;
      apiBody.messages = epistemicContext.messages.filter((m) => m.role !== 'system');
      apiBody.temperature = temperature;
    }

    if (apiEndpoint.includes('groq.com') && !groqKey) {
      console.error('[Chat API] Missing GROQ_API_KEY in server environment');
      return NextResponse.json(
        { error: 'llm_config_missing', message: 'AI engine configuration is missing on the server.' },
        { status: 503 }
      );
    }

    if (apiEndpoint.includes('groq.com')) {
      apiBody = buildGroqBodyForModel(actualModel, apiBody, safeMaxTokens);
    }

    // Setup upstream abort controller linked to client request lifecycle
    const abortController = new AbortController();
    if (request.signal) {
      request.signal.addEventListener('abort', () => abortController.abort());
    }

    let response = await fetch(apiEndpoint, {
      method: 'POST',
      headers: apiHeaders,
      body: JSON.stringify(apiBody),
      signal: abortController.signal,
    });

    // Automatic resilience: if chosen Groq model returns error, try active fallback chain
    if (!response.ok && apiEndpoint.includes('groq.com') && response.status !== 401) {
      const fallbackCandidates = ['openai/gpt-oss-20b', 'qwen/qwen3.8-27b', 'openai/gpt-oss-120b']
        .filter((candidate) => candidate !== actualModel);

      for (const fallbackModel of fallbackCandidates) {
        console.warn(`Groq model ${actualModel} returned ${response.status}. Retrying with resilient fallback ${fallbackModel}...`);
        const fallbackBody = buildGroqBodyForModel(fallbackModel, apiBody, safeMaxTokens);
        const retryResponse = await fetch(apiEndpoint, {
          method: 'POST',
          headers: apiHeaders,
          body: JSON.stringify(fallbackBody),
          signal: abortController.signal,
        }).catch(() => null);

        if (retryResponse && retryResponse.ok) {
          response = retryResponse;
          actualModel = fallbackModel;
          break;
        }
      }
    }

    if (!response.ok) {
      const errorText = await response.text().catch(() => '');
      console.error(`LLM Error from ${apiEndpoint} (status ${response.status}):`, errorText);

      if (response.status === 429) {
        return NextResponse.json(
          { error: 'llm_rate_limited', message: 'AI provider is handling high traffic. Please retry in a few seconds.' },
          { status: 429 }
        );
      }

      if (response.status === 401 || response.status === 403) {
        return NextResponse.json(
          { error: 'llm_provider_auth_error', message: 'AI provider authentication issue on server. Please contact support.' },
          { status: 503 }
        );
      }

      return NextResponse.json(
        { error: 'llm_provider_error', message: 'AI model service is temporarily busy. Please try again shortly.' },
        { status: 503 }
      );
    }

    // 3. Setup streaming response to client
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();
    let accumulatedReply = '';

    const stream = new ReadableStream({
      cancel() {
        abortController.abort();
      },
      async start(controller) {
        if (!response.body) {
          controller.close();
          return;
        }

        const reader = response.body.getReader();
        let buffer = '';

        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;

            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split('\n');
            buffer = lines.pop() || ''; // keep remaining incomplete line in buffer

            for (const line of lines) {
              const trimmed = line.trim();
              if (!trimmed) continue;
              if (trimmed.startsWith(':')) continue; // comments in SSE

              let tokenText = '';

              if (modelFormat === 'openai') {
                if (trimmed.startsWith('data: ')) {
                  const rawData = trimmed.slice(6);
                  if (rawData === '[DONE]') continue;
                  try {
                    const parsed = JSON.parse(rawData);
                    tokenText = parsed.choices?.[0]?.delta?.content || '';
                  } catch (e) {}
                }
              } else if (modelFormat === 'anthropic') {
                if (trimmed.startsWith('data: ')) {
                  const rawData = trimmed.slice(6);
                  try {
                    const parsed = JSON.parse(rawData);
                    if (parsed.type === 'content_block_delta') {
                      tokenText = parsed.delta?.text || '';
                    }
                  } catch (e) {}
                }
              }

              if (tokenText) {
                accumulatedReply += tokenText;
                controller.enqueue(encoder.encode(`data: ${JSON.stringify({ text: tokenText })}\n\n`));
              }
            }
          }
        } catch (streamErr) {
          console.error('Stream processing error:', streamErr);
          controller.error(streamErr);
        } finally {
          // Log Assistant message & API stats to DB
          if (process.env.DATABASE_URL) {
            try {
              if (accumulatedReply.trim()) {
                await prisma.message.create({
                  data: {
                    sessionId,
                    userId,
                    role: 'assistant',
                    content: accumulatedReply,
                    modelUsed: selectedModel,
                  },
                });

                await prisma.apiLog.create({
                  data: {
                    userId,
                    modelUsed: selectedModel,
                    action: 'chat',
                    tokensUsed: Math.ceil(accumulatedReply.length / 4), // Rough token usage metric
                  },
                });
              }
            } catch (dbSaveErr) {
              console.error('Database write error (assistant message):', dbSaveErr);
            }
          }
          controller.close();
        }
      },
    });

    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      },
    });

  } catch (error) {
    console.error('Proxy routing error:', error);
    return NextResponse.json({ error: 'Internal server proxy error' }, { status: 500 });
  }
}
