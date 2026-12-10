import { describe, expect, it, vi } from 'vitest'
import { prepareReceiptFile, RECEIPT_UPLOAD_LIMIT_BYTES } from './receiptImageCompression'

describe('prepareReceiptFile', () => {
	it('returns files below the limit unchanged', async () => {
		const file = new File(['small image'], 'receipt.jpg', { type: 'image/jpeg' })

		await expect(prepareReceiptFile(file)).resolves.toBe(file)
	})

	it('explains why an oversized PDF cannot be compressed', async () => {
		const file = new File([new Uint8Array(RECEIPT_UPLOAD_LIMIT_BYTES + 1)], 'receipt.pdf', { type: 'application/pdf' })

		await expect(prepareReceiptFile(file)).rejects.toThrow('PDF is over the 1.4 MB upload limit and cannot be compressed')
	})

	it('gives a clear message when an oversized image format cannot be decoded', async () => {
		const file = new File([new Uint8Array(RECEIPT_UPLOAD_LIMIT_BYTES + 1)], 'receipt.heic', { type: 'image/heic' })
		vi.stubGlobal('createImageBitmap', vi.fn().mockRejectedValue(new Error('unsupported image')))

		try {
			await expect(prepareReceiptFile(file)).rejects.toThrow('This image format cannot be compressed in your browser')
		} finally {
			vi.unstubAllGlobals()
		}
	})
})
