const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Cache-Control': 'no-store',
}

function reply(body: Record<string, unknown>, status: number) {
  return Response.json(body, { status, headers })
}

Deno.serve(async request => {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers })
  if (request.method !== 'POST') return reply({ error: 'method_not_allowed' }, 405)

  const email = Deno.env.get('KANSLIET_EMAIL')?.trim()
  const url = Deno.env.get('SUPABASE_URL')
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY')
  if (!email || !url || !anonKey) return reply({ error: 'unavailable' }, 503)

  const body = await request.json().catch(() => null)
  const password = body?.password
  if (typeof password !== 'string' || password.length === 0 || password.length > 1024) {
    return reply({ error: 'invalid_credentials' }, 400)
  }

  try {
    const response = await fetch(new URL('/auth/v1/token?grant_type=password', url), {
      method: 'POST',
      headers: { apikey: anonKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
      signal: AbortSignal.timeout(10000),
    })
    if (!response.ok) {
      const status = response.status === 429 ? 429 : response.status >= 500 ? 503 : 401
      return reply({ error: status === 401 ? 'invalid_credentials' : 'unavailable' }, status)
    }

    const { access_token, refresh_token } = await response.json()
    return reply({ access_token, refresh_token }, 200)
  } catch {
    return reply({ error: 'unavailable' }, 503)
  }
})
