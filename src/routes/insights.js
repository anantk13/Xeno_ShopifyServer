const express = require('express');
const { query, validationResult } = require('express-validator');
const { PrismaClient } = require('@prisma/client');
const { authenticate } = require('../middleware/auth');

const router = express.Router();
const prisma = new PrismaClient();

// All routes require authentication
router.use(authenticate);

// Helper function to validate date string
const isValidDate = (dateString) => {
  const date = new Date(dateString);
  return date instanceof Date && !isNaN(date);
};

// Get summary insights
router.get('/summary', async (req, res) => {
  try {
    const tenantId = req.user.tenantId;

    // Get comprehensive summary statistics
    const [
      customerCount,
      orderCount,
      productCount,
      totalRevenue,
      avgOrderValue,
      monthlyRevenue,
      newCustomersThisMonth,
      ordersThisMonth
    ] = await Promise.all([
      // Total customers
      prisma.customer.count({
        where: { tenantId }
      }),
      
      // Total orders
      prisma.order.count({
        where: { tenantId }
      }),
      
      // Total products
      prisma.product.count({
        where: { tenantId }
      }),
      
      // Total revenue
      prisma.order.aggregate({
        where: { tenantId },
        _sum: { totalPrice: true }
      }),
      
      // Average order value
      prisma.order.aggregate({
        where: { tenantId },
        _avg: { totalPrice: true }
      }),
      
      // Monthly revenue (current month)
      prisma.order.aggregate({
        where: {
          tenantId,
          orderDate: {
            gte: new Date(new Date().getFullYear(), new Date().getMonth(), 1)
          }
        },
        _sum: { totalPrice: true }
      }),
      
      // New customers this month
      prisma.customer.count({
        where: {
          tenantId,
          createdAt: {
            gte: new Date(new Date().getFullYear(), new Date().getMonth(), 1)
          }
        }
      }),
      
      // Orders this month
      prisma.order.count({
        where: {
          tenantId,
          orderDate: {
            gte: new Date(new Date().getFullYear(), new Date().getMonth(), 1)
          }
        }
      })
    ]);

    res.json({
      summary: {
        totalCustomers: customerCount,
        totalOrders: orderCount,
        totalProducts: productCount,
        totalRevenue: parseFloat(totalRevenue._sum.totalPrice || 0),
        averageOrderValue: parseFloat(avgOrderValue._avg.totalPrice || 0),
        monthlyRevenue: parseFloat(monthlyRevenue._sum.totalPrice || 0),
        newCustomersThisMonth,
        ordersThisMonth
      }
    });

  } catch (error) {
    console.error('Get summary insights error:', error);
    res.status(500).json({
      error: 'Internal server error',
      message: 'Failed to fetch summary insights'
    });
  }
});

// Get orders by date (with date range filtering)
router.get('/orders-by-date', [
  query('start_date')
    .optional()
    .custom(value => {
      if (!isValidDate(value)) {
        throw new Error('start_date must be a valid date');
      }
      return true;
    }),
  query('end_date')
    .optional()
    .custom(value => {
      if (!isValidDate(value)) {
        throw new Error('end_date must be a valid date');
      }
      return true;
    }),
  query('group_by')
    .optional()
    .isIn(['day', 'week', 'month'])
    .withMessage('group_by must be one of: day, week, month')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        error: 'Validation failed',
        details: errors.array()
      });
    }

    const tenantId = req.user.tenantId;
    const { start_date, end_date, group_by = 'day' } = req.query;

    // Default to last 30 days if no dates provided
    const endDate = end_date ? new Date(end_date) : new Date();
    const startDate = start_date ? new Date(start_date) : new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

    // Ensure end date is end of day
    endDate.setHours(23, 59, 59, 999);
    startDate.setHours(0, 0, 0, 0);

    let dateFormat;
    let groupBy;

    switch (group_by) {
      case 'day':
        dateFormat = 'YYYY-MM-DD';
        groupBy = 'day';
        break;
      case 'week':
        dateFormat = 'YYYY-"W"WW';
        groupBy = 'week';
        break;
      case 'month':
        dateFormat = 'YYYY-MM';
        groupBy = 'month';
        break;
      default:
        dateFormat = 'YYYY-MM-DD';
        groupBy = 'day';
    }

    // Use raw SQL for better date grouping
    const orders = await prisma.$queryRaw`
      SELECT 
        DATE_TRUNC(${groupBy}, "orderDate") as period,
        COUNT(*)::int as order_count,
        SUM("totalPrice")::float as total_revenue,
        AVG("totalPrice")::float as avg_order_value
      FROM "orders" 
      WHERE "tenantId" = ${tenantId}
        AND "orderDate" >= ${startDate}
        AND "orderDate" <= ${endDate}
      GROUP BY period
      ORDER BY period ASC
    `;

    // Transform the results to a more frontend-friendly format
    const ordersByDate = orders.map(order => ({
      date: order.period.toISOString().split('T')[0], // Format as YYYY-MM-DD
      orderCount: order.order_count,
      totalRevenue: parseFloat(order.total_revenue || 0),
      avgOrderValue: parseFloat(order.avg_order_value || 0)
    }));

    res.json({
      ordersBy: groupBy,
      dateRange: {
        startDate: startDate.toISOString().split('T')[0],
        endDate: endDate.toISOString().split('T')[0]
      },
      data: ordersByDate
    });

  } catch (error) {
    console.error('Get orders by date error:', error);
    res.status(500).json({
      error: 'Internal server error',
      message: 'Failed to fetch orders by date'
    });
  }
});

// Get top customers by spend
router.get('/top-customers', [
  query('limit')
    .optional()
    .isInt({ min: 1, max: 100 })
    .withMessage('limit must be an integer between 1 and 100'),
  query('period')
    .optional()
    .isIn(['all_time', '30_days', '90_days', '1_year'])
    .withMessage('period must be one of: all_time, 30_days, 90_days, 1_year')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        error: 'Validation failed',
        details: errors.array()
      });
    }

    const tenantId = req.user.tenantId;
    const limit = parseInt(req.query.limit || 5);
    const period = req.query.period || 'all_time';

    // Calculate date filter based on period
    let dateFilter = {};
    const now = new Date();
    
    switch (period) {
      case '30_days':
        dateFilter = {
          orderDate: {
            gte: new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000)
          }
        };
        break;
      case '90_days':
        dateFilter = {
          orderDate: {
            gte: new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000)
          }
        };
        break;
      case '1_year':
        dateFilter = {
          orderDate: {
            gte: new Date(now.getTime() - 365 * 24 * 60 * 60 * 1000)
          }
        };
        break;
      default:
        // all_time - no date filter
        break;
    }

    // Get top customers with their order statistics
    const topCustomers = await prisma.customer.findMany({
      where: {
        tenantId,
        orders: period !== 'all_time' ? {
          some: dateFilter
        } : undefined
      },
      include: {
        orders: {
          where: dateFilter,
          select: {
            totalPrice: true,
            orderDate: true
          }
        },
        _count: {
          select: {
            orders: {
              where: dateFilter
            }
          }
        }
      },
      take: limit * 2 // Get more than needed to calculate spending for the period
    });

    // Calculate period-specific spending and sort
    const customersWithPeriodSpend = topCustomers.map(customer => {
      const periodSpend = customer.orders.reduce((sum, order) => sum + parseFloat(order.totalPrice), 0);
      const orderCount = customer._count.orders;
      
      return {
        id: customer.id,
        firstName: customer.firstName,
        lastName: customer.lastName,
        email: customer.email,
        totalSpent: parseFloat(customer.totalSpent), // All-time spend
        periodSpend, // Period-specific spend
        ordersCount: customer.ordersCount, // All-time order count
        periodOrderCount: orderCount, // Period-specific order count
        avgOrderValue: orderCount > 0 ? periodSpend / orderCount : 0,
        lastOrderDate: customer.orders.length > 0 ? 
          new Date(Math.max(...customer.orders.map(o => new Date(o.orderDate).getTime()))).toISOString() : null
      };
    })
    .filter(customer => customer.periodSpend > 0) // Only customers with spending in the period
    .sort((a, b) => b.periodSpend - a.periodSpend)
    .slice(0, limit);

    res.json({
      period,
      limit,
      topCustomers: customersWithPeriodSpend
    });

  } catch (error) {
    console.error('Get top customers error:', error);
    res.status(500).json({
      error: 'Internal server error',
      message: 'Failed to fetch top customers'
    });
  }
});

// Get product performance insights
router.get('/product-performance', [
  query('limit')
    .optional()
    .isInt({ min: 1, max: 50 })
    .withMessage('limit must be an integer between 1 and 50'),
  query('sort_by')
    .optional()
    .isIn(['revenue', 'quantity', 'orders'])
    .withMessage('sort_by must be one of: revenue, quantity, orders'),
  query('period')
    .optional()
    .isIn(['all_time', '30_days', '90_days', '1_year'])
    .withMessage('period must be one of: all_time, 30_days, 90_days, 1_year')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        error: 'Validation failed',
        details: errors.array()
      });
    }

    const tenantId = req.user.tenantId;
    const limit = parseInt(req.query.limit || 10);
    const sortBy = req.query.sort_by || 'revenue';
    const period = req.query.period || 'all_time';

    // Calculate date filter based on period
    let dateFilter = {};
    const now = new Date();
    
    switch (period) {
      case '30_days':
        dateFilter = {
          order: {
            orderDate: {
              gte: new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000)
            }
          }
        };
        break;
      case '90_days':
        dateFilter = {
          order: {
            orderDate: {
              gte: new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000)
            }
          }
        };
        break;
      case '1_year':
        dateFilter = {
          order: {
            orderDate: {
              gte: new Date(now.getTime() - 365 * 24 * 60 * 60 * 1000)
            }
          }
        };
        break;
      default:
        // all_time - no date filter
        break;
    }

    // Get product performance data
    const productPerformance = await prisma.product.findMany({
      where: {
        tenantId,
        orderItems: period !== 'all_time' ? {
          some: dateFilter
        } : {
          some: {}
        }
      },
      include: {
        orderItems: {
          where: period !== 'all_time' ? dateFilter : {},
          include: {
            order: {
              select: {
                orderDate: true
              }
            }
          }
        }
      }
    });

    // Calculate performance metrics
    const performanceData = productPerformance.map(product => {
      const revenue = product.orderItems.reduce((sum, item) => sum + parseFloat(item.totalPrice), 0);
      const quantitySold = product.orderItems.reduce((sum, item) => sum + item.quantity, 0);
      const orderCount = new Set(product.orderItems.map(item => item.orderId)).size;
      
      return {
        id: product.id,
        title: product.title,
        handle: product.handle,
        vendor: product.vendor,
        productType: product.productType,
        price: parseFloat(product.price || 0),
        inventoryQuantity: product.inventoryQuantity,
        revenue,
        quantitySold,
        orderCount,
        avgPricePerUnit: quantitySold > 0 ? revenue / quantitySold : 0
      };
    })
    .filter(product => product.quantitySold > 0) // Only products with sales
    .sort((a, b) => {
      switch (sortBy) {
        case 'quantity':
          return b.quantitySold - a.quantitySold;
        case 'orders':
          return b.orderCount - a.orderCount;
        default: // revenue
          return b.revenue - a.revenue;
      }
    })
    .slice(0, limit);

    res.json({
      period,
      sortBy,
      limit,
      products: performanceData
    });

  } catch (error) {
    console.error('Get product performance error:', error);
    res.status(500).json({
      error: 'Internal server error',
      message: 'Failed to fetch product performance'
    });
  }
});

// Get revenue trends (advanced analytics)
router.get('/revenue-trends', [
  query('start_date')
    .optional()
    .custom(value => {
      if (!isValidDate(value)) {
        throw new Error('start_date must be a valid date');
      }
      return true;
    }),
  query('end_date')
    .optional()
    .custom(value => {
      if (!isValidDate(value)) {
        throw new Error('end_date must be a valid date');
      }
      return true;
    }),
  query('group_by')
    .optional()
    .isIn(['day', 'week', 'month'])
    .withMessage('group_by must be one of: day, week, month')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        error: 'Validation failed',
        details: errors.array()
      });
    }

    const tenantId = req.user.tenantId;
    const { start_date, end_date, group_by = 'day' } = req.query;

    // Default to last 90 days if no dates provided
    const endDate = end_date ? new Date(end_date) : new Date();
    const startDate = start_date ? new Date(start_date) : new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);

    endDate.setHours(23, 59, 59, 999);
    startDate.setHours(0, 0, 0, 0);

    const groupBy = group_by === 'week' ? 'week' : group_by === 'month' ? 'month' : 'day';

    // Get revenue trends with growth calculations
    const trends = await prisma.$queryRaw`
      SELECT 
        DATE_TRUNC(${groupBy}, "orderDate") as period,
        COUNT(*)::int as order_count,
        SUM("totalPrice")::float as revenue,
        AVG("totalPrice")::float as avg_order_value,
        COUNT(DISTINCT "customerId")::int as unique_customers
      FROM "orders" 
      WHERE "tenantId" = ${tenantId}
        AND "orderDate" >= ${startDate}
        AND "orderDate" <= ${endDate}
      GROUP BY period
      ORDER BY period ASC
    `;

    // Calculate period-over-period growth
    const trendsWithGrowth = trends.map((trend, index) => {
      const previousTrend = index > 0 ? trends[index - 1] : null;
      
      let revenueGrowth = 0;
      let orderGrowth = 0;
      
      if (previousTrend && previousTrend.revenue > 0) {
        revenueGrowth = ((trend.revenue - previousTrend.revenue) / previousTrend.revenue) * 100;
      }
      
      if (previousTrend && previousTrend.order_count > 0) {
        orderGrowth = ((trend.order_count - previousTrend.order_count) / previousTrend.order_count) * 100;
      }
      
      return {
        period: trend.period.toISOString().split('T')[0],
        revenue: parseFloat(trend.revenue || 0),
        orderCount: trend.order_count,
        avgOrderValue: parseFloat(trend.avg_order_value || 0),
        uniqueCustomers: trend.unique_customers,
        revenueGrowth,
        orderGrowth
      };
    });

    res.json({
      groupBy,
      dateRange: {
        startDate: startDate.toISOString().split('T')[0],
        endDate: endDate.toISOString().split('T')[0]
      },
      trends: trendsWithGrowth
    });

  } catch (error) {
    console.error('Get revenue trends error:', error);
    res.status(500).json({
      error: 'Internal server error',
      message: 'Failed to fetch revenue trends'
    });
  }
});

// Get customer acquisition insights
router.get('/customer-acquisition', [
  query('group_by')
    .optional()
    .isIn(['day', 'week', 'month'])
    .withMessage('group_by must be one of: day, week, month'),
  query('period')
    .optional()
    .isIn(['30_days', '90_days', '1_year'])
    .withMessage('period must be one of: 30_days, 90_days, 1_year')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        error: 'Validation failed',
        details: errors.array()
      });
    }

    const tenantId = req.user.tenantId;
    const { group_by = 'week', period = '90_days' } = req.query;

    // Calculate date range
    const now = new Date();
    let startDate;
    
    switch (period) {
      case '30_days':
        startDate = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
        break;
      case '1_year':
        startDate = new Date(now.getTime() - 365 * 24 * 60 * 60 * 1000);
        break;
      default: // 90_days
        startDate = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);
    }

    const groupBy = group_by === 'week' ? 'week' : group_by === 'month' ? 'month' : 'day';

    // Get customer acquisition data
    const acquisition = await prisma.$queryRaw`
      SELECT 
        DATE_TRUNC(${groupBy}, "createdAt") as period,
        COUNT(*)::int as new_customers,
        COUNT(CASE WHEN "acceptsMarketing" = true THEN 1 END)::int as marketing_opt_in
      FROM "customers" 
      WHERE "tenantId" = ${tenantId}
        AND "createdAt" >= ${startDate}
        AND "createdAt" <= ${now}
      GROUP BY period
      ORDER BY period ASC
    `;

    const acquisitionData = acquisition.map(data => ({
      period: data.period.toISOString().split('T')[0],
      newCustomers: data.new_customers,
      marketingOptIn: data.marketing_opt_in,
      optInRate: data.new_customers > 0 ? (data.marketing_opt_in / data.new_customers) * 100 : 0
    }));

    res.json({
      groupBy,
      period,
      dateRange: {
        startDate: startDate.toISOString().split('T')[0],
        endDate: now.toISOString().split('T')[0]
      },
      acquisition: acquisitionData
    });

  } catch (error) {
    console.error('Get customer acquisition error:', error);
    res.status(500).json({
      error: 'Internal server error',
      message: 'Failed to fetch customer acquisition data'
    });
  }
});

module.exports = router;