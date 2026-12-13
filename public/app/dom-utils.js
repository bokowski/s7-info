/**
 * Escape a value for safe use inside HTML text or a quoted attribute.
 * Use for anything that comes from the API before putting it into innerHTML.
 */
function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/**
 * DOM Update Manager
 * 
 * Utility class for smart DOM updates that preserve scroll position
 * and provide smooth animations without complete content replacement.
 */

class DOMUpdateManager {
    constructor() {
        this.scrollState = new Map();
        this.animationQueue = [];
        this.isAnimating = false;
    }

    /**
     * Save current scroll positions for containers and window
     * @param {Array<string>} containerIds - IDs of containers to track
     * @returns {Object} Scroll state object
     */
    saveScrollState(containerIds = []) {
        const state = {
            window: {
                x: window.scrollX,
                y: window.scrollY
            },
            containers: new Map()
        };

        // Save scroll positions for specified containers
        containerIds.forEach(id => {
            const element = document.getElementById(id);
            if (element) {
                state.containers.set(id, {
                    scrollTop: element.scrollTop,
                    scrollLeft: element.scrollLeft
                });
            }
        });

        return state;
    }

    /**
     * Restore scroll positions from saved state
     * @param {Object} state - Previously saved scroll state
     */
    restoreScrollState(state) {
        if (!state) return;

        // Restore window scroll position
        if (state.window) {
            window.scrollTo(state.window.x, state.window.y);
        }

        // Restore container scroll positions
        if (state.containers) {
            state.containers.forEach((scrollPos, id) => {
                const element = document.getElementById(id);
                if (element) {
                    element.scrollTop = scrollPos.scrollTop;
                    element.scrollLeft = scrollPos.scrollLeft;
                }
            });
        }
    }

    /**
     * Execute a callback while preserving scroll positions
     * @param {Function} callback - Function to execute
     * @param {Array<string>} containerIds - Container IDs to preserve scroll for
     */
    preserveScrollPosition(callback, containerIds = []) {
        const scrollState = this.saveScrollState(containerIds);
        
        try {
            callback();
        } finally {
            // Use requestAnimationFrame to ensure DOM updates are complete
            requestAnimationFrame(() => {
                this.restoreScrollState(scrollState);
            });
        }
    }

    /**
     * Smart update for train lists - only updates changed items
     * @param {HTMLElement} container - Container element
     * @param {Array} newData - New train data
     * @param {Array} oldData - Previous train data  
     * @param {Function} createElementFn - Function to create DOM element from data
     * @param {string} keyField - Field to use as unique identifier
     */
    updateTrainList(container, newData, oldData = [], createElementFn, keyField = 'tripId') {
        if (!container) return;

        // If this is the first update (oldData is empty) and we have many new items,
        // use a simple innerHTML replacement to avoid animation issues
        if (oldData.length === 0 && newData.length > 0) {
            const htmlContent = newData.map(item => createElementFn(item)).join('');
            container.innerHTML = htmlContent;
            return;
        }

        // Create maps for efficient lookup
        const oldMap = new Map(oldData.map(item => [item[keyField], item]));
        const newMap = new Map(newData.map(item => [item[keyField], item]));
        
        // Get existing DOM elements
        const existingElements = new Map();
        Array.from(container.children).forEach(child => {
            const key = child.dataset.trainId || child.dataset.key;
            if (key) {
                existingElements.set(key, child);
            }
        });

        // Determine what needs to be added, updated, or removed
        const toAdd = [];
        const toUpdate = [];
        const toRemove = [];

        // Check for additions and updates
        newData.forEach(item => {
            const key = item[keyField];
            const oldItem = oldMap.get(key);
            const existingElement = existingElements.get(key);

            if (!oldItem) {
                // New item
                toAdd.push({ key, item, position: newData.indexOf(item) });
            } else if (!this.deepEqual(item, oldItem)) {
                // Updated item
                toUpdate.push({ key, item, element: existingElement, position: newData.indexOf(item) });
            }
        });

        // Check for removals
        oldData.forEach(item => {
            const key = item[keyField];
            if (!newMap.has(key)) {
                const element = existingElements.get(key);
                if (element) {
                    toRemove.push({ key, element });
                }
            }
        });

        // Perform updates with animations
        this.performAnimatedUpdates(container, { toAdd, toUpdate, toRemove }, createElementFn);
    }

    /**
     * Perform animated updates to the DOM
     * @param {HTMLElement} container - Container element
     * @param {Object} changes - Changes to apply
     * @param {Function} createElementFn - Function to create new elements
     */
    performAnimatedUpdates(container, { toAdd, toUpdate, toRemove }, createElementFn) {
        // Remove old elements with fade out
        toRemove.forEach(({ element }) => {
            element.classList.add('removing');
            setTimeout(() => {
                if (element.parentNode === container) {
                    container.removeChild(element);
                }
            }, 300);
        });

        // Update existing elements
        toUpdate.forEach(({ item, element, position }) => {
            if (element) {
                element.classList.add('updating');
                
                // Create new content
                const newElement = createElementFn(item);
                const tempDiv = document.createElement('div');
                tempDiv.innerHTML = newElement;
                // Get the first element child (skip text nodes like whitespace)
                const newContent = tempDiv.firstElementChild;
                
                // Replace content while preserving element
                if (newContent) {
                    element.innerHTML = newContent.innerHTML || '';
                    element.className = newContent.className || '';
                }
                
                // Copy data attributes
                if (newContent && newContent.attributes) {
                    Array.from(newContent.attributes).forEach(attr => {
                        if (attr.name.startsWith('data-')) {
                            element.setAttribute(attr.name, attr.value);
                        }
                    });
                }

                setTimeout(() => {
                    element.classList.remove('updating');
                }, 100);
            }
        });

        // Add new elements with fade in
        toAdd.forEach(({ item, position }) => {
            const elementHTML = createElementFn(item);
            const tempDiv = document.createElement('div');
            tempDiv.innerHTML = elementHTML;
            const newElement = tempDiv.firstElementChild;
            
            if (newElement) {
                newElement.classList.add('new');
                
                // Insert at correct position
                const existingChildren = Array.from(container.children);
                const insertBefore = existingChildren[position];
                
                if (insertBefore) {
                    container.insertBefore(newElement, insertBefore);
                } else {
                    container.appendChild(newElement);
                }

                // Animate in
                setTimeout(() => {
                    newElement.classList.remove('new');
                }, 100);
            }
        });
    }

    /**
     * Update single element content with animation
     * @param {HTMLElement} element - Element to update
     * @param {string} newContent - New HTML content
     */
    updateElementContent(element, newContent) {
        if (!element) return;

        element.classList.add('updating');
        
        setTimeout(() => {
            element.innerHTML = newContent;
            element.classList.remove('updating');
        }, 150);
    }

    /**
     * Show loading overlay on container without removing existing content
     * @param {HTMLElement} container - Container element
     * @param {string} message - Loading message
     */
    showLoadingOverlay(container, message = 'Loading...') {
        if (!container) return;

        // Remove existing overlay
        this.hideLoadingOverlay(container);

        const overlay = document.createElement('div');
        overlay.className = 'loading-overlay';
        overlay.innerHTML = `
            <div class="loading-overlay-content">
                <div class="loading-spinner"></div>
                <p>${message}</p>
            </div>
        `;

        container.style.position = 'relative';
        container.appendChild(overlay);

        // Animate in
        setTimeout(() => {
            overlay.classList.add('visible');
        }, 10);
    }

    /**
     * Hide loading overlay
     * @param {HTMLElement} container - Container element
     */
    hideLoadingOverlay(container) {
        if (!container) return;

        const overlay = container.querySelector('.loading-overlay');
        if (overlay) {
            overlay.classList.remove('visible');
            setTimeout(() => {
                if (overlay.parentNode === container) {
                    container.removeChild(overlay);
                }
            }, 300);
        }
    }

    /**
     * Deep equality check for objects
     * @param {*} obj1 - First object
     * @param {*} obj2 - Second object
     * @returns {boolean} True if objects are deeply equal
     */
    deepEqual(obj1, obj2) {
        if (obj1 === obj2) return true;
        
        if (obj1 == null || obj2 == null) return obj1 === obj2;
        
        if (typeof obj1 !== typeof obj2) return false;
        
        if (typeof obj1 !== 'object') return obj1 === obj2;
        
        if (Array.isArray(obj1) !== Array.isArray(obj2)) return false;
        
        const keys1 = Object.keys(obj1);
        const keys2 = Object.keys(obj2);
        
        if (keys1.length !== keys2.length) return false;
        
        for (let key of keys1) {
            if (!keys2.includes(key)) return false;
            if (!this.deepEqual(obj1[key], obj2[key])) return false;
        }
        
        return true;
    }

    /**
     * Create fade transition effect
     * @param {HTMLElement} element - Element to fade
     * @param {string} direction - 'in' or 'out'
     * @param {number} duration - Duration in milliseconds
     */
    fadeTransition(element, direction = 'in', duration = 300) {
        if (!element) return Promise.resolve();

        return new Promise(resolve => {
            element.style.transition = `opacity ${duration}ms ease`;
            
            if (direction === 'out') {
                element.style.opacity = '0';
            } else {
                element.style.opacity = '1';
            }

            setTimeout(() => {
                element.style.transition = '';
                resolve();
            }, duration);
        });
    }
}

// Export for use in other files
if (typeof module !== 'undefined' && module.exports) {
    module.exports = { DOMUpdateManager, escapeHtml };
} else if (typeof window !== 'undefined') {
    window.DOMUpdateManager = DOMUpdateManager;
}