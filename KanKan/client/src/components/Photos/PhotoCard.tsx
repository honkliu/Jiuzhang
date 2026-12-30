import React from 'react';
import {
  IconButton, Box,
  Button, Checkbox,
} from '@mui/material';
import { Delete, AutoAwesome as ExtractIcon } from '@mui/icons-material';
import { photoService, type PhotoDto } from '@/services/photo.service';

interface PhotoCardProps {
  photo: PhotoDto;
  /** Edits folded under this photo; shown as a number in the corner. */
  stackedCount?: number;
  onClick: () => void;
  onDelete?: () => void;
  onExtract?: (photo: PhotoDto) => void;
  onOpenReceipt?: (photo: PhotoDto) => void;
  isSelected?: boolean;
  onToggleSelect?: (id: string) => void;
}

const PhotoCard: React.FC<PhotoCardProps> = ({ photo, stackedCount = 0, onClick, onDelete, onExtract, onOpenReceipt, isSelected = false, onToggleSelect }) => {
  const imageUrl = photoService.getImageUrl(photo);
  const photoLabel = photoService.getDisplayLabel(photo);
  const hasReceipt = photo.associatedReceiptIds.length > 0;

  return (
    <>
      <Box
        sx={{
          position: 'relative',
          cursor: 'pointer',
          borderRadius: '4px',
          overflow: 'hidden',
          border: '1px solid',
          borderColor: isSelected ? 'primary.main' : 'divider',
          boxShadow: isSelected ? 'inset 0 0 0 1px #07c160' : 'none',
          transition: 'border-color 120ms ease, background-color 120ms ease',
          '&:hover': { borderColor: 'primary.main' },
        }}
        onClick={onClick}
      >
        {onToggleSelect && (
          <Box sx={{
            position: 'absolute', top: 8, left: 8, zIndex: 2,
            bgcolor: 'rgba(255,255,255,0.85)', borderRadius: 1, p: 0.2,
          }}>
            <Checkbox size="small" checked={isSelected}
              onClick={(e: React.MouseEvent) => { e.stopPropagation(); onToggleSelect(photo.id); }}
              sx={{ '&.Mui-checked': { color: 'primary.main' } }} />
          </Box>
        )}
        <Box
          component="img"
          src={imageUrl}
          alt={photoLabel}
          loading="lazy"
          decoding="async"
          sx={{
            display: 'block',
            width: '100%',
            height: 118,
            objectFit: 'cover',
            bgcolor: 'rgba(15,23,42,0.06)',
          }}
        />
        <Box sx={{ position: 'absolute', top: 8, right: 8, zIndex: 2, display: 'flex', gap: 0.5 }}>
          <IconButton
            size="small"
            sx={{
              width: 20,
              height: 20,
              p: 0.15,
              bgcolor: 'rgba(255,255,255,0.92)',
            }}
            onClick={(e) => {
              e.stopPropagation();
              onDelete?.();
            }}
          >
            <Delete sx={{ fontSize: 13 }} />
          </IconButton>
        </Box>
        {stackedCount > 0 && (
          <Box sx={{
            position: 'absolute', right: 8, bottom: 8, zIndex: 3, pointerEvents: 'none',
            minWidth: 20, height: 20, px: '6px', borderRadius: '10px',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            bgcolor: 'rgba(0,0,0,0.6)', color: '#fff', fontSize: '0.72rem', lineHeight: 1,
          }}>
            {stackedCount}
          </Box>
        )}
        <Box sx={{ position: 'absolute', left: 8, right: 8, bottom: 8, zIndex: 2, display: 'flex', gap: 0.75 }}>
          {onExtract && (
            <Button
              size="small"
              variant="contained"
              startIcon={<ExtractIcon sx={{ fontSize: 15 }} />}
              onClick={(e) => {
                e.stopPropagation();
                onExtract(photo);
              }}
              sx={{
                height: 20,
                minHeight: 20,
                maxHeight: 20,
                minWidth: 0,
                px: '6px',
                py: '2px',
                borderRadius: '4px',
                textTransform: 'none',
                boxShadow: 'none',
                fontSize: '0.72rem',
                lineHeight: 1,
                '& .MuiButton-startIcon': { mr: 0.25 },
              }}
            >
              提取
            </Button>
          )}
          {hasReceipt && onOpenReceipt && (
            <Button
              size="small"
              variant="outlined"
              onClick={(e) => {
                e.stopPropagation();
                onOpenReceipt?.(photo);
              }}
              sx={{
                height: 20,
                minHeight: 20,
                maxHeight: 20,
                minWidth: 0,
                px: '6px',
                py: '2px',
                borderRadius: '4px',
                textTransform: 'none',
                fontSize: '0.72rem',
                lineHeight: 1,
                bgcolor: 'rgba(255,255,255,0.92)',
                borderColor: 'divider',
              }}
            >
              票据
            </Button>
          )}
        </Box>
      </Box>
    </>
  );
};

export default PhotoCard;
