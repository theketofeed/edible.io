export const RECEIPT_UPLOAD_LIMIT_BYTES = 1_400_000

const TARGET_MINIMUM_WIDTH = 1200
const JPEG_QUALITIES = [0.92, 0.84, 0.76, 0.68, 0.6]

export async function prepareReceiptFile(file: File): Promise<File> {
	if (file.size <= RECEIPT_UPLOAD_LIMIT_BYTES) return file

	if (file.type === 'application/pdf') {
		throw new Error('This PDF is over the 1.4 MB upload limit and cannot be compressed. Please choose a smaller PDF or upload a receipt photo.')
	}

	if (!file.type.startsWith('image/')) {
		throw new Error('This file is over the 1.4 MB upload limit and cannot be compressed. Please choose a smaller JPG, PNG, or PDF.')
	}

	let image: ImageBitmap
	try {
		image = await createImageBitmap(file, { imageOrientation: 'from-image' })
	} catch {
		throw new Error('This image format cannot be compressed in your browser. Please use a JPG or PNG image under 1.4 MB.')
	}

	try {
		const canvas = document.createElement('canvas')
		const context = canvas.getContext('2d')
		if (!context) {
			throw new Error('This image could not be compressed in your browser. Please choose a smaller JPG or PNG.')
		}

		const encode = async (scale: number, quality: number): Promise<Blob> => {
			canvas.width = Math.round(image.width * scale)
			canvas.height = Math.round(image.height * scale)
			context.fillStyle = '#fff'
			context.fillRect(0, 0, canvas.width, canvas.height)
			context.drawImage(image, 0, 0, canvas.width, canvas.height)

			const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', quality))
			if (!blob) {
				throw new Error('This image could not be compressed in your browser. Please choose a smaller JPG or PNG.')
			}
			return blob
		}

		for (const quality of JPEG_QUALITIES) {
			const blob = await encode(1, quality)
			if (blob.size <= RECEIPT_UPLOAD_LIMIT_BYTES) {
				return createJpegFile(file, blob)
			}
		}

		const minimumWidth = Math.min(TARGET_MINIMUM_WIDTH, Math.round(image.width * 0.6))
		const minimumScale = minimumWidth / image.width
		let smallest = await encode(minimumScale, 0.6)
		if (smallest.size > RECEIPT_UPLOAD_LIMIT_BYTES) {
			throw new Error(`This image is too large to compress below 1.4 MB while keeping its width at ${minimumWidth} px. Please choose a smaller image.`)
		}

		let lowerScale = minimumScale
		let upperScale = 1
		for (let attempt = 0; attempt < 8; attempt++) {
			const scale = (lowerScale + upperScale) / 2
			const candidate = await encode(scale, 0.6)
			if (candidate.size <= RECEIPT_UPLOAD_LIMIT_BYTES) {
				smallest = candidate
				lowerScale = scale
			} else {
				upperScale = scale
			}
		}

		return createJpegFile(file, smallest)
	} catch (error) {
		if (error instanceof Error && error.message.startsWith('This image')) throw error
		throw new Error('This image is too large to compress in your browser. Please choose a smaller image.')
	} finally {
		image.close()
	}
}

function createJpegFile(original: File, blob: Blob): File {
	const baseName = original.name.replace(/\.[^.]+$/, '') || 'receipt'
	return new File([blob], `${baseName}.jpg`, {
		type: 'image/jpeg',
		lastModified: original.lastModified
	})
}
