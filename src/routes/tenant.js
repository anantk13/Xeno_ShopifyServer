const express = require('express');
const { body, validationResult } = require('express-validator');
const { PrismaClient } = require('@prisma/client');
const { authenticate } = require('../middleware/auth');

const router = express.Router();
const prisma = new PrismaClient();

// All routes require authentication
router.use(authenticate);

// Get current tenant information
router.get('/profile', async (req, res) => {
  try {
    const tenant = await prisma.tenant.findUnique({
      where: { id: req.user.tenantId },
      select: {
        id: true,
        name: true,
        email: true,
        shopifyStoreUrl: true,
        isActive: true,
        createdAt: true,
        updatedAt: true,
        _count: {
          select: {
            customers: true,
            orders: true,
            products: true,
            customEvents: true
          }
        }
      }
    });

    if (!tenant) {
      return res.status(404).json({
        error: 'Not found',
        message: 'Tenant not found'
      });
    }

    res.json({
      tenant
    });

  } catch (error) {
    console.error('Get tenant profile error:', error);
    res.status(500).json({
      error: 'Internal server error',
      message: 'Failed to fetch tenant profile'
    });
  }
});

// Update tenant information
router.put('/profile', [
  body('name')
    .optional()
    .trim()
    .isLength({ min: 2, max: 100 })
    .withMessage('Name must be between 2 and 100 characters'),
  body('email')
    .optional()
    .isEmail()
    .normalizeEmail()
    .withMessage('Valid email is required')
], async (req, res) => {
  try {
    // Check validation errors
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        error: 'Validation failed',
        details: errors.array()
      });
    }

    const { name, email } = req.body;
    const updateData = {};

    if (name !== undefined) updateData.name = name;
    if (email !== undefined) updateData.email = email;

    if (Object.keys(updateData).length === 0) {
      return res.status(400).json({
        error: 'Bad request',
        message: 'No valid fields provided for update'
      });
    }

    // Check if email is already taken (if updating email)
    if (email) {
      const existingTenant = await prisma.tenant.findFirst({
        where: {
          email,
          id: { not: req.user.tenantId }
        }
      });

      if (existingTenant) {
        return res.status(409).json({
          error: 'Conflict',
          message: 'Email is already in use by another tenant'
        });
      }
    }

    const updatedTenant = await prisma.tenant.update({
      where: { id: req.user.tenantId },
      data: {
        ...updateData,
        updatedAt: new Date()
      },
      select: {
        id: true,
        name: true,
        email: true,
        shopifyStoreUrl: true,
        isActive: true,
        createdAt: true,
        updatedAt: true
      }
    });

    res.json({
      message: 'Profile updated successfully',
      tenant: updatedTenant
    });

  } catch (error) {
    console.error('Update tenant profile error:', error);
    
    if (error.code === 'P2002') {
      return res.status(409).json({
        error: 'Conflict',
        message: 'Email is already in use'
      });
    }
    
    res.status(500).json({
      error: 'Internal server error',
      message: 'Failed to update tenant profile'
    });
  }
});

// Update Shopify credentials
router.put('/shopify-credentials', [
  body('shopifyAccessToken')
    .isLength({ min: 10 })
    .withMessage('Valid Shopify access token is required'),
  body('shopifyApiKey')
    .optional()
    .isLength({ min: 5 })
    .withMessage('Shopify API key must be at least 5 characters')
], async (req, res) => {
  try {
    // Check validation errors
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        error: 'Validation failed',
        details: errors.array()
      });
    }

    const { shopifyAccessToken, shopifyApiKey } = req.body;

    // Test new credentials
    const ShopifyService = require('../services/shopify');
    try {
      const shopify = new ShopifyService(req.tenant.shopifyStoreUrl, shopifyAccessToken);
      await shopify.getShop(); // This will throw if credentials are invalid
    } catch (error) {
      return res.status(400).json({
        error: 'Invalid Shopify credentials',
        message: error.message
      });
    }

    // Update credentials
    const updatedTenant = await prisma.tenant.update({
      where: { id: req.user.tenantId },
      data: {
        shopifyAccessToken,
        shopifyApiKey: shopifyApiKey || null,
        updatedAt: new Date()
      },
      select: {
        id: true,
        name: true,
        email: true,
        shopifyStoreUrl: true,
        isActive: true,
        updatedAt: true
      }
    });

    res.json({
      message: 'Shopify credentials updated successfully',
      tenant: updatedTenant
    });

  } catch (error) {
    console.error('Update Shopify credentials error:', error);
    res.status(500).json({
      error: 'Internal server error',
      message: 'Failed to update Shopify credentials'
    });
  }
});

// Get tenant statistics
router.get('/stats', async (req, res) => {
  try {
    const tenantId = req.user.tenantId;

    // Get comprehensive stats
    const [
      customerCount,
      orderCount,
      productCount,
      customEventCount,
      totalRevenue,
      recentOrders,
      topCustomers
    ] = await Promise.all([
      // Customer count
      prisma.customer.count({
        where: { tenantId }
      }),
      
      // Order count
      prisma.order.count({
        where: { tenantId }
      }),
      
      // Product count
      prisma.product.count({
        where: { tenantId }
      }),
      
      // Custom event count
      prisma.customEvent.count({
        where: { tenantId }
      }),
      
      // Total revenue
      prisma.order.aggregate({
        where: { tenantId },
        _sum: { totalPrice: true }
      }),
      
      // Recent orders (last 30 days)
      prisma.order.count({
        where: {
          tenantId,
          orderDate: {
            gte: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)
          }
        }
      }),
      
      // Top 5 customers by total spent
      prisma.customer.findMany({
        where: { tenantId },
        orderBy: { totalSpent: 'desc' },
        take: 5,
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
          totalSpent: true,
          ordersCount: true
        }
      })
    ]);

    // Calculate average order value
    const avgOrderValue = orderCount > 0 ? 
      (totalRevenue._sum.totalPrice || 0) / orderCount : 0;

    res.json({
      stats: {
        customers: customerCount,
        orders: orderCount,
        products: productCount,
        customEvents: customEventCount,
        totalRevenue: totalRevenue._sum.totalPrice || 0,
        avgOrderValue,
        recentOrders,
        topCustomers
      }
    });

  } catch (error) {
    console.error('Get tenant stats error:', error);
    res.status(500).json({
      error: 'Internal server error',
      message: 'Failed to fetch tenant statistics'
    });
  }
});

// Deactivate tenant account
router.post('/deactivate', async (req, res) => {
  try {
    await prisma.tenant.update({
      where: { id: req.user.tenantId },
      data: {
        isActive: false,
        updatedAt: new Date()
      }
    });

    res.json({
      message: 'Account deactivated successfully'
    });

  } catch (error) {
    console.error('Deactivate tenant error:', error);
    res.status(500).json({
      error: 'Internal server error',
      message: 'Failed to deactivate account'
    });
  }
});

// Delete tenant account and all associated data
router.delete('/account', async (req, res) => {
  try {
    // This will cascade delete all related data due to the Prisma schema
    await prisma.tenant.delete({
      where: { id: req.user.tenantId }
    });

    res.json({
      message: 'Account and all associated data deleted successfully'
    });

  } catch (error) {
    console.error('Delete tenant account error:', error);
    res.status(500).json({
      error: 'Internal server error',
      message: 'Failed to delete account'
    });
  }
});

module.exports = router;