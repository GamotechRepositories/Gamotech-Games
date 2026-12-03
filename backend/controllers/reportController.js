import Game from '../model/games.js'
import Operator from '../model/operator.js'
import {
  getPlayersFromOperations,
  getRevenueFromOperations,
  getSessionStats as fetchOperationsStats,
} from '../services/sessionApi.js'

const handleError = (res, error, statusCode = 500) => {
  res.status(statusCode).json({
    success: false,
    message: error.message,
  })
}

export const getDashboardStats = async (req, res) => {
  try {
    const startOfToday = new Date()
    startOfToday.setHours(0, 0, 0, 0)

    const [
      totalOperators,
      totalGames,
      games,
      overallStatsRes,
      todayStatsRes,
      revenueRes,
    ] = await Promise.all([
      Operator.countDocuments(),
      Game.countDocuments(),
      Game.find()
        .select('name code category status')
        .sort({ sortOrder: 1, createdAt: -1 })
        .limit(5),
      fetchOperationsStats().catch(() => null),
      fetchOperationsStats({ from: startOfToday.toISOString() }).catch(
        () => null
      ),
      getRevenueFromOperations().catch(() => null),
    ])

    const overallSummary = overallStatsRes?.data?.summary || {}
    const todaySummary = todayStatsRes?.data?.summary || {}
    const totalBet = Number(overallSummary.totalBet || 0)
    const totalPayout = Number(overallSummary.totalPayout || 0)

    const share = games.length ? Math.round(100 / games.length) : 0
    const fallbackTopGames = games.map((game) => ({
      name: game.name,
      code: game.code,
      percentage: share,
      revenue: 0,
    }))

    const opsRevenueChart = revenueRes?.data?.revenueChart || []
    const opsTopGames = revenueRes?.data?.topGames || []

    res.status(200).json({
      success: true,
      stats: {
        totalOperators,
        totalGames,
        totalPlayers: Number(overallSummary.uniquePlayers || 0),
        totalRevenue: Math.round((totalBet - totalPayout) * 100) / 100,
        betsToday: Number(todaySummary.totalBet || 0),
        winsToday: Number(todaySummary.totalPayout || 0),
        activeSessions: Number(overallSummary.activeSessions || 0),
        apiCalls: Number(overallSummary.totalRounds || 0),
        trends: {
          totalOperators: 0,
          totalGames: 0,
          totalPlayers: 0,
          totalRevenue: Number(revenueRes?.data?.stats?.monthlyGrowth || 0),
          betsToday: 0,
          winsToday: 0,
          activeSessions: 0,
          apiCalls: 0,
        },
      },
      revenueChart: opsRevenueChart,
      topGames: opsTopGames.length ? opsTopGames : fallbackTopGames,
      recentTransactions: [],
      liveActivity: [],
      games,
    })
  } catch (error) {
    handleError(res, error)
  }
}

export const getPlayers = async (req, res) => {
  try {
    const params = {}
    if (req.query.operatorId) params.operatorId = req.query.operatorId
    if (req.query.search) params.search = req.query.search

    const [{ data }, operators] = await Promise.all([
      getPlayersFromOperations(params),
      Operator.find().select('partner_code operator_name').lean(),
    ])

    const operatorNameMap = new Map(
      operators.map((op) => [op.partner_code, op.operator_name])
    )

    const players = (data?.players || []).map((player) => ({
      ...player,
      operatorName: operatorNameMap.get(player.operator) || player.operator,
      joined: player.joinedAt
        ? new Date(player.joinedAt).toLocaleDateString('en-IN', {
            day: '2-digit',
            month: 'short',
            year: 'numeric',
          })
        : '—',
    }))

    res.status(200).json({
      success: true,
      count: players.length,
      players,
    })
  } catch (error) {
    const status = error.response?.status || 500
    const message = error.response?.data?.message || error.message
    res.status(status).json({
      success: false,
      message,
    })
  }
}

export const getTransactions = async (req, res) => {
  try {
    res.status(200).json({
      success: true,
      count: 0,
      transactions: [],
    })
  } catch (error) {
    handleError(res, error)
  }
}

export const getWallet = async (req, res) => {
  try {
    const operators = await Operator.find()
      .select('operator_name partner_code status')
      .sort({ createdAt: -1 })

    const wallets = operators.map((operator) => ({
      id: operator._id,
      operator: operator.operator_name || operator.partner_code,
      balance: 0,
      locked: 0,
      available: 0,
      status: operator.status,
    }))

    res.status(200).json({
      success: true,
      summary: {
        totalBalance: 0,
        depositsToday: 0,
        withdrawalsToday: 0,
        pendingRequests: 0,
      },
      wallets,
    })
  } catch (error) {
    handleError(res, error)
  }
}

export const getRevenue = async (req, res) => {
  try {
    const params = {}
    if (req.query.operatorId) params.operatorId = req.query.operatorId
    if (req.query.from) params.from = req.query.from
    if (req.query.to) params.to = req.query.to

    const [revenueRes, operators, games] = await Promise.all([
      getRevenueFromOperations(params),
      Operator.find()
        .select('partner_code operator_name status ggr settlement_cycle')
        .sort({ createdAt: -1 })
        .lean(),
      Game.find().select('name code').sort({ sortOrder: 1, createdAt: -1 }).lean(),
    ])

    const opsData = revenueRes?.data || {}
    const operatorInfoMap = new Map(
      operators.map((op) => [op.partner_code, op])
    )
    const gameNameMap = new Map(
      games.map((g) => [String(g.code || '').toUpperCase(), g.name])
    )

    const opsByOperator = Array.isArray(opsData.byOperator)
      ? opsData.byOperator
      : []
    const opsOperatorMap = new Map(
      opsByOperator.map((item) => [item.operatorId, item])
    )

    const targetOperators = params.operatorId
      ? operators.filter(
          (op) => op.partner_code === String(params.operatorId).trim().toUpperCase()
        )
      : operators

    const mergedByOperator = targetOperators.map((op) => {
      const stats = opsOperatorMap.get(op.partner_code)
      const revenue = stats?.revenue ?? 0
      const ggrRate = Number(op.ggr ?? 0)
      const ggrAmount = Math.round(revenue * (ggrRate / 100) * 100) / 100
      return {
        operatorId: op.partner_code,
        operatorName: op.operator_name || op.partner_code,
        status: op.status,
        ggrRate,
        ggrAmount,
        settlementCycle: op.settlement_cycle || 'monthly',
        totalBet: stats?.totalBet ?? 0,
        totalPayout: stats?.totalPayout ?? 0,
        revenue,
        rtp: stats?.rtp ?? 0,
        rounds: stats?.rounds ?? 0,
        players: stats?.players ?? 0,
        share: stats?.share ?? 0,
      }
    })

    // Include any operators present in session events even if deleted from Operator collection
    for (const item of opsByOperator) {
      if (!operatorInfoMap.has(item.operatorId)) {
        mergedByOperator.push({
          ...item,
          operatorName: item.operatorId,
          status: 'inactive',
          ggrRate: 0,
          ggrAmount: 0,
          settlementCycle: 'monthly',
        })
      }
    }

    mergedByOperator.sort(
      (a, b) => b.revenue - a.revenue || b.totalBet - a.totalBet
    )

    const topGames = Array.isArray(opsData.topGames) && opsData.topGames.length
      ? opsData.topGames.map((g) => ({
          ...g,
          name: gameNameMap.get(String(g.code || '').toUpperCase()) || g.name,
        }))
      : games.slice(0, 5).map((game) => ({
          name: game.name,
          code: game.code,
          percentage: games.length ? Math.round(100 / Math.min(5, games.length)) : 0,
          revenue: 0,
          bets: 0,
          payouts: 0,
          rounds: 0,
        }))

    const byGame = Array.isArray(opsData.byGame)
      ? opsData.byGame.map((g) => ({
          ...g,
          name: gameNameMap.get(String(g.code || '').toUpperCase()) || g.name,
        }))
      : []

    const totalGgrAmount =
      Math.round(
        mergedByOperator.reduce((sum, o) => sum + (Number(o.ggrAmount) || 0), 0) *
          100
      ) / 100

    const stats = {
      ...(opsData.stats || {
        totalRevenue: 0,
        monthlyGrowth: 0,
        operatorRevenue: 0,
        gameRevenue: 0,
        totalBet: 0,
        totalPayout: 0,
        totalRounds: 0,
        activeOperators: 0,
        rtp: 0,
        trends: {
          totalRevenue: 0,
          monthlyGrowth: 0,
          operatorRevenue: 0,
          gameRevenue: 0,
        },
      }),
      totalGgrAmount,
    }

    res.status(200).json({
      success: true,
      stats,
      revenueChart: opsData.revenueChart || [],
      byOperator: mergedByOperator,
      byGame,
      topGames,
    })
  } catch (error) {
    const status = error.response?.status || 503
    const message =
      error.response?.data?.message ||
      error.message ||
      'Failed to load revenue from operations service'
    res.status(status).json({
      success: false,
      message,
    })
  }
}

export const getAnalytics = async (req, res) => {
  try {
    const [totalGames, totalOperators] = await Promise.all([
      Game.countDocuments(),
      Operator.countDocuments(),
    ])

    res.status(200).json({
      success: true,
      stats: {
        dailyActiveUsers: 0,
        sessionsToday: 0,
        gamesPlayed: 0,
        growthRate: 0,
        trends: {
          dailyActiveUsers: 0,
          sessionsToday: 0,
          gamesPlayed: 0,
          growthRate: 0,
        },
      },
      metrics: [
        { metric: 'Total Games', value: String(totalGames), change: '—' },
        { metric: 'Total Operators', value: String(totalOperators), change: '—' },
        { metric: 'Daily Active Users', value: '0', change: '—' },
        { metric: 'Avg Session Duration', value: '—', change: '—' },
        { metric: 'Conversion Rate', value: '—', change: '—' },
        { metric: 'Retention (7-day)', value: '—', change: '—' },
      ],
    })
  } catch (error) {
    handleError(res, error)
  }
}

export const getApiLogs = async (req, res) => {
  try {
    res.status(200).json({
      success: true,
      count: 0,
      logs: [],
    })
  } catch (error) {
    handleError(res, error)
  }
}
