const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { body, validationResult } = require('express-validator');
const { PrismaClient } = require('@prisma/client');

const router = express.Router();
const prisma = new PrismaClient();

// Validation middleware
const validateTenantRegistration = [
  body('name')
    .trim()
    .isLength({ min: 2, max: 100 })
    .withMessage('Name must be between 2 and 100 characters'),
  body('email')
    .isEmail()
    .normalizeEmail()
    .withMessage('Valid email is required'),
  body('shopifyStoreUrl')
    .isURL()
    .withMessage('Valid Shopify store URL is required'),
  body('shopifyAccessToken')
    .isLength({ min: 10 })
    .withMessage('Valid Shopify access token is required')
];

const validateLogin = [
  body('email')
    .isEmail()
    .normalizeEmail()
    .withMessage('Valid email is required'),
  body('shopifyStoreUrl')
    .isURL()
    .withMessage('Valid Shopify store URL is required')
];

// Helper function to generate JWT
const generateToken = (tenantId, email) => {
  return jwt.sign(
    { tenantId, email },
    process.env.JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRES_IN || '7d' }
  );
};

// Register a new tenant
router.post('/register', validateTenantRegistration, async (req, res) => {
  try {
    // Check validation errors
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        error: 'Validation failed',
        details: errors.array()
      });
    }

    const { name, email, shopifyStoreUrl, shopifyAccessToken, shopifyApiKey } = req.body;

    // Normalize Shopify store URL
    const normalizedUrl = shopifyStoreUrl.replace(/\/$/, ''); // Remove trailing slash

    // Check if tenant already exists
    const existingTenant = await prisma.tenant.findFirst({
      where: {
        OR: [
          { email },
          { shopifyStoreUrl: normalizedUrl }
        ]
      }
    });

    if (existingTenant) {
      return res.status(409).json({
        error: 'Conflict',
        message: 'Tenant with this email or store URL already exists'
      });
    }

    // Test Shopify connection
    const ShopifyService = require('../services/shopify');
    try {
      const shopify = new ShopifyService(normalizedUrl, shopifyAccessToken);
      const shopInfo = await shopify.getShop();
      
      // Verify the shop URL matches
      if (!shopInfo.domain.includes(normalizedUrl.replace('https://', '').replace('http://', ''))) {
        return res.status(400).json({
          error: 'Invalid credentials',
          message: 'Shopify store URL does not match the provided access token'
        });
      }
    } catch (error) {
      return res.status(400).json({
        error: 'Invalid Shopify credentials',
        message: error.message
      });
    }

    // Create new tenant
    const tenant = await prisma.tenant.create({
      data: {
        name,
        email,
        shopifyStoreUrl: normalizedUrl,
        shopifyAccessToken,
        shopifyApiKey: shopifyApiKey || null
      }
    });

    // Generate JWT token
    const token = generateToken(tenant.id, tenant.email);

    // Return success response (don't include sensitive data)
    res.status(201).json({
      message: 'Tenant registered successfully',
      token,
      tenant: {
        id: tenant.id,
        name: tenant.name,
        email: tenant.email,
        shopifyStoreUrl: tenant.shopifyStoreUrl,
        isActive: tenant.isActive,
        createdAt: tenant.createdAt
      }
    });

  } catch (error) {
    console.error('Tenant registration error:', error);
    
    if (error.code === 'P2002') {
      return res.status(409).json({
        error: 'Conflict',
        message: 'Tenant with this email or store URL already exists'
      });
    }
    
    res.status(500).json({
      error: 'Internal server error',
      message: 'Failed to register tenant'
    });
  }
});

// Login tenant
router.post('/login', validateLogin, async (req, res) => {
  try {
    // Check validation errors
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        error: 'Validation failed',
        details: errors.array()
      });
    }

    const { email, shopifyStoreUrl } = req.body;

    // Normalize Shopify store URL
    const normalizedUrl = shopifyStoreUrl.replace(/\/$/, '');

    // Find tenant
    const tenant = await prisma.tenant.findFirst({
      where: {
        email,
        shopifyStoreUrl: normalizedUrl,
        isActive: true
      }
    });

    if (!tenant) {
      return res.status(401).json({
        error: 'Invalid credentials',
        message: 'No active tenant found with these credentials'
      });
    }

    // Generate JWT token
    const token = generateToken(tenant.id, tenant.email);

    res.json({
      message: 'Login successful',
      token,
      tenant: {
        id: tenant.id,
        name: tenant.name,
        email: tenant.email,
        shopifyStoreUrl: tenant.shopifyStoreUrl,
        isActive: tenant.isActive,
        createdAt: tenant.createdAt
      }
    });

  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({
      error: 'Internal server error',
      message: 'Login failed'
    });
  }
});

// Verify token (for frontend to check if user is still authenticated)
router.get('/verify', async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({
        error: 'Unauthorized',
        message: 'No token provided'
      });
    }
    
    const token = authHeader.substring(7);
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    
    // Get tenant information
    const tenant = await prisma.tenant.findUnique({
      where: { id: decoded.tenantId },
      select: {
        id: true,
        name: true,
        email: true,
        shopifyStoreUrl: true,
        isActive: true,
        createdAt: true
      }
    });
    
    if (!tenant || !tenant.isActive) {
      return res.status(401).json({
        error: 'Unauthorized',
        message: 'Invalid tenant or tenant is inactive'
      });
    }
    
    res.json({
      valid: true,
      tenant
    });
    
  } catch (error) {
    if (error.name === 'JsonWebTokenError' || error.name === 'TokenExpiredError') {
      return res.status(401).json({
        error: 'Unauthorized',
        message: 'Invalid or expired token'
      });
    }
    
    console.error('Token verification error:', error);
    res.status(500).json({
      error: 'Internal server error',
      message: 'Token verification failed'
    });
  }
});

// Refresh token
router.post('/refresh', async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({
        error: 'Unauthorized',
        message: 'No token provided'
      });
    }
    
    const token = authHeader.substring(7);
    
    // Verify token (allow expired tokens for refresh)
    let decoded;
    try {
      decoded = jwt.verify(token, process.env.JWT_SECRET);
    } catch (error) {
      if (error.name === 'TokenExpiredError') {
        decoded = jwt.decode(token);
      } else {
        throw error;
      }
    }
    
    // Check if tenant is still active
    const tenant = await prisma.tenant.findUnique({
      where: { id: decoded.tenantId }
    });
    
    if (!tenant || !tenant.isActive) {
      return res.status(401).json({
        error: 'Unauthorized',
        message: 'Invalid tenant or tenant is inactive'
      });
    }
    
    // Generate new token
    const newToken = generateToken(tenant.id, tenant.email);
    
    res.json({
      message: 'Token refreshed successfully',
      token: newToken
    });
    
  } catch (error) {
    console.error('Token refresh error:', error);
    res.status(401).json({
      error: 'Unauthorized',
      message: 'Token refresh failed'
    });
  }
});

module.exports = router;